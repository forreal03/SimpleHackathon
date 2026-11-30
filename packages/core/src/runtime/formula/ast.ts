// Tables of the formula language (design doc 2.1–2.4): operators, functions with their arity, limits
// and the name rule. Node shapes are in ../types.ts. Membership checks go through arrays, never
// `key in object`, so names like "constructor" or "__proto__" never match.
import type { BinaryOp, FuncName, UnaryOp } from "../types.js";

export const UNARY_OPS: readonly UnaryOp[] = ["-", "not"];
export const BINARY_OPS: readonly BinaryOp[] = ["+", "-", "*", "/", "^", "<", "<=", ">", ">=", "==", "!=", "and", "or"];
export const COMPARISONS: readonly string[] = ["<", "<=", ">", ">=", "==", "!="];
/** Keywords; they cannot be names or parts of names. */
export const RESERVED_WORDS: readonly string[] = ["and", "or", "not"];

/** How many arguments a function takes. `max` is Infinity for the variadic ones (still at most LIMITS.args). */
export interface Arity {
  min: number;
  max: number;
}

const VARIADIC: Arity = { min: 1, max: Infinity };
const ONE: Arity = { min: 1, max: 1 };
const THREE: Arity = { min: 3, max: 3 };

/** Functions with their arity, in the order error messages list them. */
export const FUNCTIONS: Readonly<Record<FuncName, Arity>> = {
  min: VARIADIC, max: VARIADIC, sum: VARIADIC, avg: VARIADIC, abs: ONE, sqrt: ONE,
  round: { min: 1, max: 2 }, floor: ONE, ceil: ONE, clamp: THREE, if: THREE,
};
export const FUNCTION_NAMES = Object.keys(FUNCTIONS) as FuncName[];

/**
 * length: UTF-16 code units of source; nodes: AST nodes; depth: AST depth (a lone literal has depth 1)
 * and, while parsing, nesting of brackets, calls and prefix operators; args: arguments of one call;
 * number: largest absolute value of a number; name: characters of a NAME; roundDigits: the largest d
 * of round(x, d); exponent: the largest e of a ^ e. Both d and e are integer literals.
 */
export const LIMITS = { length: 500, nodes: 200, depth: 32, args: 16, number: 1e9, name: 100, roundDigits: 6, exponent: 4 } as const;

/** NAME of design doc 2.2: one to three lower-case ASCII parts joined by ".", e.g. `crit.idea`. */
export const NAME_RE = /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*){0,2}$/;

/** A name part no formula may use (design doc D3): `__…`, constructor, prototype. */
export function isForbiddenPart(part: string): boolean {
  return part.slice(0, 2) === "__" || part === "constructor" || part === "prototype";
}

/** A valid NAME: the pattern, the length, no reserved or forbidden part. */
export function isName(name: unknown): name is string {
  if (typeof name !== "string" || name.length > LIMITS.name || !NAME_RE.test(name)) return false;
  return name.split(".").every((part) => RESERVED_WORDS.indexOf(part) < 0 && !isForbiddenPart(part));
}

export function isFuncName(value: unknown): value is FuncName {
  return typeof value === "string" && FUNCTION_NAMES.indexOf(value as FuncName) >= 0;
}

/** A number node holding an integer from 0 to `max`: the exponent of ^ and the digits of round(). */
export function isSmallInt(node: unknown, max: number): boolean {
  if (typeof node !== "object" || node === null) return false;
  const { k, v } = node as { k?: unknown; v?: unknown };
  return k === "n" && typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;
}

/** "1개", "1개 이상", "1~2개" for arity messages. */
export function arityText(f: FuncName): string {
  const { min, max } = FUNCTIONS[f];
  return max === Infinity ? `${min}개 이상` : min === max ? `${min}개` : `${min}~${max}개`;
}
