// The formula interpreter (design doc 2.6). Numeric faults become 0 and leave a warning code with the
// AST path where they happened, so staff see the problem in the results preview.
import { EngineError } from "../errors.js";
import { ENGINE_MESSAGES } from "../messages.js";
import type { Ast, BinaryNode, CallNode, Evaluation, FormulaVars, FormulaWarning, FormulaWarningCode } from "../types.js";
import { fmt, hasOwn, roundHalfAway } from "../util.js";
import { validateAst } from "./validate.js";

/**
 * Interprets an AST with the given variable values. The AST is validated first (E_AST_INVALID), and a
 * variable without a number throws E_VAR_MISSING. Division by zero (DIV0), the square root of a
 * negative number (SQRT_NEG) and a result that is not finite (NONFINITE) give 0 for that operation
 * and one warning per (code, path). `and`, `or` and `if` evaluate only what they need. Never returns -0.
 */
export function evaluate(ast: Ast, vars: FormulaVars): Evaluation {
  const check = validateAst(ast);
  if (!check.ok) throw new EngineError("E_AST_INVALID", [ENGINE_MESSAGES.AST_INVALID, ...check.errors.map((e) => `${e.path}: ${e.message}`)]);
  const warnings: FormulaWarning[] = [];
  const fault = (code: FormulaWarningCode, path: string): number => {
    if (!warnings.some((w) => w.code === code && w.path === path)) warnings.push({ code, path });
    return 0;
  };
  const finite = (x: number, path: string): number => (Number.isFinite(x) ? x : fault("NONFINITE", path));

  const ev = (node: Ast, path: string): number => {
    if (node.k === "n") return node.v;
    if (node.k === "v") {
      const value = hasOwn(vars, node.n) ? vars[node.n] : undefined;
      if (typeof value !== "number") throw new EngineError("E_VAR_MISSING", [path, fmt(ENGINE_MESSAGES.VAR_MISSING, { name: node.n })]);
      return finite(value, path);
    }
    if (node.k === "u") {
      const a = ev(node.a, `${path}.a`);
      return node.o === "-" ? -a : a === 0 ? 1 : 0;
    }
    return node.k === "b" ? binary(node, path) : call(node, path);
  };

  const binary = (node: BinaryNode, path: string): number => {
    const { o } = node;
    const a = ev(node.a, `${path}.a`);
    if (o === "and" || o === "or") return (o === "and" ? a !== 0 && ev(node.b, `${path}.b`) !== 0 : a !== 0 || ev(node.b, `${path}.b`) !== 0) ? 1 : 0;
    if (o === "^") {
      let r = 1;
      for (let i = 0; i < (node.b as { v: number }).v; i++) r = r * a;
      return finite(r, path);
    }
    const b = ev(node.b, `${path}.b`);
    if (o === "/") return b === 0 ? fault("DIV0", path) : finite(a / b, path);
    if (o === "+" || o === "-" || o === "*") return finite(o === "+" ? a + b : o === "-" ? a - b : a * b, path);
    const holds = o === "<" ? a < b : o === "<=" ? a <= b : o === ">" ? a > b : o === ">=" ? a >= b : o === "==" ? a === b : a !== b;
    return holds ? 1 : 0;
  };

  const call = (node: CallNode, path: string): number => {
    const { f } = node;
    const arg = (i: number) => ev(node.a[i]!, `${path}.a[${i}]`);
    if (f === "if") return arg(0) !== 0 ? arg(1) : arg(2);
    const xs = node.a.map((_, i) => arg(i));
    const x = xs[0]!;
    if (f === "min" || f === "max") {
      let m = x;
      for (const v of xs) if (f === "min" ? v < m : v > m) m = v;
      return m;
    }
    if (f === "sum" || f === "avg") {
      let total = 0;
      for (const v of xs) total += v;
      return finite(f === "sum" ? total : total / xs.length, path);
    }
    if (f === "sqrt") return x < 0 ? fault("SQRT_NEG", path) : Math.sqrt(x);
    if (f === "round") return roundHalfAway(x, xs.length > 1 ? xs[1]! : 0);
    if (f === "clamp") return Math.min(Math.max(x, xs[1]!), xs[2]!);
    return f === "abs" ? Math.abs(x) : f === "floor" ? Math.floor(x) : Math.ceil(x);
  };

  const value = ev(check.ast, "$");
  return { value: value === 0 ? 0 : value, warnings };
}
