// The condition language (design doc 7.1–7.3): one guard for shape and limits, then evaluation
// against one person. There are no regular expressions; `matches` is an unknown operator here.
import { EngineError } from "./errors.js";
import { ENGINE_MESSAGES } from "./messages.js";
import type { Answer, Cond, CondFailure, CondOp, CondResult, Person } from "./types.js";
import { hasOwn } from "./util.js";

/** Operators of a field check: the only registry (DIV-10); config cannot add to it. */
export const COND_OPS: readonly CondOp[] = ["eq", "ne", "in", "nin", "gt", "gte", "lt", "lte", "exists", "domain_in"];
/** depth: nesting of all/any/not; nodes: conditions in all; list: items of one list; text: characters of a text value. */
export const COND_LIMITS = { depth: 16, nodes: 100, list: 200, text: 200 } as const;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const NUMBER_RE = /^\s*-?\d+(?:\.\d+)?\s*$/;

type Scalar = string | number | boolean;
const LISTS = ["in", "nin", "domain_in"];
const SIZES = ["gt", "gte", "lt", "lte"];
/** Fields read in lower case; text compared with them is lowered too. */
const LOWERED = ["email_domain", "hosted_domain"];

/**
 * Evaluates `cond` for one person. No answer (7.3) fails every check except `ne`, `nin` and
 * `exists: false`. On a multi answer `ne` and `nin` pass when no element matches, the others when one
 * does. Failures carry condition-side facts only (path, field, op), never anyone's answer. A condition
 * of the wrong shape or over the limits throws E_COND_MALFORMED or E_COND_LIMIT before evaluation.
 */
export function evaluateCondition(cond: Cond, person: Person): CondResult {
  guardCondition(cond);
  const failed: CondFailure[] = [];
  return check(cond, person, "", failed) ? { ok: true, failed: [] } : { ok: false, failed };
}

/** Throws unless `cond` has the shape and size of design doc 7.1. Never recurses past the depth limit. */
export function guardCondition(cond: unknown): void {
  let nodes = 0;
  const walk = (c: unknown, path: string, depth: number): void => {
    if (++nodes > COND_LIMITS.nodes || depth > COND_LIMITS.depth) throw fault("E_COND_LIMIT", path);
    if (typeof c !== "object" || c === null || Array.isArray(c)) throw fault("E_COND_MALFORMED", path);
    const o = c as Record<string, unknown>;
    const keys = Object.keys(o);
    const kind = keys.length === 1 && ["all", "any", "not"].indexOf(keys[0]!) >= 0 ? keys[0]! : "field";
    if (kind === "field") return keys.length > 0 ? guardField(o, keys, path) : undefined;
    const list = kind === "not" ? [o.not] : o[kind];
    if (!Array.isArray(list)) throw fault("E_COND_MALFORMED", path);
    if (list.length > COND_LIMITS.list) throw fault("E_COND_LIMIT", path);
    list.forEach((child, i) => walk(child, join(path, kind === "not" ? kind : `${kind}[${i}]`), depth + 1));
  };
  walk(cond, "", 0);
}

function guardField(o: Record<string, unknown>, keys: string[], path: string): void {
  const at = keys.indexOf("field");
  const op = keys.length === 2 && at >= 0 ? keys[1 - at]! : "";
  if (typeof o.field !== "string" || COND_OPS.indexOf(op as CondOp) < 0) throw fault("E_COND_MALFORMED", path);
  const many = LISTS.indexOf(op) >= 0;
  const values: unknown[] = many && Array.isArray(o[op]) ? (o[op] as unknown[]) : [o[op]];
  if (values.length > COND_LIMITS.list || values.some((v) => typeof v === "string" && v.length > COND_LIMITS.text)) throw fault("E_COND_LIMIT", path);
  if ((many && (!Array.isArray(o[op]) || values.length === 0)) || !values.every((v) => fits(op, v))) throw fault("E_COND_MALFORMED", path);
}

function fits(op: string, v: unknown): boolean {
  const finite = typeof v === "number" && Number.isFinite(v);
  if (op === "exists" || op === "domain_in") return op === "exists" ? typeof v === "boolean" : typeof v === "string" && v !== "";
  return SIZES.indexOf(op) >= 0 ? finite || (typeof v === "string" && DATE_RE.test(v)) : finite || typeof v === "string" || typeof v === "boolean";
}

function check(cond: Cond, person: Person, path: string, failed: CondFailure[]): boolean {
  const c = cond as Record<string, unknown>;
  // `all` reports every failing child; `any` itself, then why each child failed; `not` itself.
  if (hasOwn(c, "all")) return (c.all as Cond[]).map((x, i) => check(x, person, join(path, `all[${i}]`), failed)).every(Boolean);
  if (hasOwn(c, "any")) {
    const reasons: CondFailure[] = [];
    if ((c.any as Cond[]).some((x, i) => check(x, person, join(path, `any[${i}]`), reasons))) return true;
    return fail(failed, { path, field: null, op: "any" }, reasons);
  }
  if (hasOwn(c, "not")) return !check(c.not as Cond, person, join(path, "not"), []) || fail(failed, { path, field: null, op: "not" });
  if (!hasOwn(c, "field")) return true;
  const field = c.field as string;
  const op = COND_OPS.filter((k) => hasOwn(c, k))[0]!;
  const low = (v: unknown) => (typeof v === "string" && LOWERED.indexOf(field) >= 0 ? v.toLowerCase() : v);
  const want = Array.isArray(c[op]) ? (c[op] as unknown[]).map(low) : low(c[op]);
  return test(op, want, answered(read(person, field))) || fail(failed, { path, field, op });
}

function fail(failed: CondFailure[], failure: CondFailure, more: CondFailure[] = []): false {
  failed.push(failure, ...more);
  return false;
}

/** The special fields of design doc 7.2, else the person's own answer. */
function read(person: Person, field: string): Answer | undefined {
  const { email, hosted_domain: hd, verified } = person;
  if (field === "email") return email;
  if (field === "email_domain") return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  if (field === "hosted_domain") return hd ? hd.toLowerCase() : null;
  if (field.slice(0, 9) === "verified.") return verified && hasOwn(verified, field.slice(9)) && verified[field.slice(9)] === true ? true : null;
  return hasOwn(person.answers, field) ? person.answers[field] : undefined;
}

/** The answer as a list without blank text; null when nothing is left (no answer). `false` is an answer. */
function answered(answer: Answer | undefined): Scalar[] | null {
  const list: readonly unknown[] = Array.isArray(answer) ? answer : [answer];
  const kept = list.filter((x): x is Scalar => x !== null && x !== undefined && !(typeof x === "string" && x.trim() === ""));
  return kept.length > 0 ? kept : null;
}

function test(op: CondOp, want: unknown, values: Scalar[] | null): boolean {
  if (values === null) return op === "ne" || op === "nin" || (op === "exists" && want === false);
  if (op === "exists") return want === true;
  if (op === "ne" || op === "nin") return !values.some((x) => one(op === "ne" ? "eq" : "in", x, want));
  return values.some((x) => one(op, x, want));
}

function one(op: CondOp, x: Scalar, want: unknown): boolean {
  if (op === "eq") return String(x) === String(want);
  if (op === "in") return (want as Scalar[]).some((v) => String(x) === String(v));
  if (op === "domain_in") {
    // The part after the last "@" (or the whole value) equals a domain or ends with "." + it.
    const domain = String(x).slice(String(x).lastIndexOf("@") + 1).toLowerCase();
    return (want as string[]).some((d) => domain === d.toLowerCase() || domain.slice(-d.length - 1) === `.${d.toLowerCase()}`);
  }
  // Numbers with numbers (an answer may be numeric text), "YYYY-MM-DD" with dates; otherwise false.
  const a = typeof want === "number" ? (typeof x === "number" ? x : typeof x === "string" && NUMBER_RE.test(x) ? Number(x) : NaN) : typeof x === "string" && DATE_RE.test(x) ? x : NaN;
  const b = want as number | string;
  return !(typeof a === "number" && Number.isNaN(a)) && (op === "gt" ? a > b : op === "gte" ? a >= b : op === "lt" ? a < b : a <= b);
}

function join(path: string, segment: string): string {
  return path === "" ? segment : `${path}.${segment}`;
}

function fault(code: "E_COND_MALFORMED" | "E_COND_LIMIT", path: string): EngineError {
  return new EngineError(code, [path === "" ? "$" : path, code === "E_COND_LIMIT" ? ENGINE_MESSAGES.COND_LIMIT : ENGINE_MESSAGES.COND_MALFORMED]);
}
