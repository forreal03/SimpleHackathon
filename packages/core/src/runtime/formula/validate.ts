// validateAst (design doc 2.5): the AST from _config or event.json is untrusted data, so every load
// and every evaluation checks node kinds, exact keys, operators, functions, arity, limits and names.
import { AST_ISSUES } from "../messages.js";
import type { Ast, AstCheck, AstIssue, AstIssueCode } from "../types.js";
import { fmt, show } from "../util.js";
import { BINARY_OPS, FUNCTIONS, LIMITS, UNARY_OPS, arityText, isFuncName, isName, isSmallInt } from "./ast.js";

const KINDS = ["n", "v", "u", "b", "c"];
const KEYS = ["k,v", "k,n", "a,k,o", "a,b,k,o", "a,f,k"];

/**
 * Checks an AST, and its variable names against `allowed` when given. Returns the input typed as an
 * Ast only when nothing is wrong; otherwise every issue in visiting order. The node and depth limits
 * stop the walk at once, so a huge or deep input costs no more than LIMITS allow.
 */
export function validateAst(ast: unknown, allowed?: readonly string[]): AstCheck {
  const errors: AstIssue[] = [];
  let nodes = 0;
  let stopped = false;
  const fail = (path: string, code: AstIssueCode, args: Record<string, string | number> = {}): void => {
    errors.push({ path, code, message: fmt(AST_ISSUES[code], args) });
  };
  const visit = (node: unknown, path: string, depth: number): void => {
    if (stopped) return;
    if (++nodes > LIMITS.nodes || depth > LIMITS.depth) {
      stopped = true;
      return fail(path, nodes > LIMITS.nodes ? "A_NODE_LIMIT" : "A_DEPTH_LIMIT");
    }
    if (typeof node !== "object" || node === null || Array.isArray(node)) return fail(path, "A_NOT_NODE", { value: show(node) });
    const n = node as Record<string, unknown>;
    const kind = KINDS.indexOf(n.k as string);
    if (kind < 0) return fail(path, "A_KIND", { value: show(n.k) });
    const keys = Object.keys(n).sort().join(",");
    if (keys !== KEYS[kind]) return fail(path, "A_KEYS", { value: keys });
    if (n.k === "n") {
      if (typeof n.v !== "number" || !Number.isFinite(n.v) || Math.abs(n.v) > LIMITS.number) fail(path, "A_NUMBER", { value: show(n.v) });
    } else if (n.k === "v") {
      if (!isName(n.n)) fail(path, "A_NAME", { value: show(n.n) });
      else if (allowed && allowed.indexOf(n.n) < 0) fail(path, "A_VAR_NOT_ALLOWED", { value: show(n.n) });
    } else if (n.k === "u") {
      if (UNARY_OPS.indexOf(n.o as never) < 0) fail(path, "A_OP", { value: show(n.o) });
      visit(n.a, `${path}.a`, depth + 1);
    } else if (n.k === "b") {
      if (BINARY_OPS.indexOf(n.o as never) < 0) fail(path, "A_OP", { value: show(n.o) });
      else if (n.o === "^" && !isSmallInt(n.b, LIMITS.exponent)) fail(`${path}.b`, "A_EXPONENT");
      visit(n.a, `${path}.a`, depth + 1);
      visit(n.b, `${path}.b`, depth + 1);
    } else {
      const args = n.a;
      if (!isFuncName(n.f)) fail(path, "A_FUNC", { value: show(n.f) });
      if (!Array.isArray(args) || args.length > LIMITS.args) return fail(path, "A_ARGS");
      if (isFuncName(n.f)) {
        const { min, max } = FUNCTIONS[n.f];
        if (args.length < min || args.length > max) fail(path, "A_ARITY", { f: n.f, want: arityText(n.f), n: args.length });
        else if (n.f === "round" && args.length === 2 && !isSmallInt(args[1], LIMITS.roundDigits)) fail(`${path}.a[1]`, "A_ROUND_DIGITS");
      }
      for (let i = 0; i < args.length && !stopped; i++) visit(args[i], `${path}.a[${i}]`, depth + 1);
    }
  };
  visit(ast, "$", 1);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, ast: ast as Ast };
}
