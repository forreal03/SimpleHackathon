// Name resolution for formula errors (design doc 2.8, 2.9): why a name cannot be used here and which
// known name was probably meant. Node-side only and outside the formula engine's size budget, so the
// parser itself stays small.
import { FUNCTION_NAMES } from "../runtime/formula/ast.js";
import { FORMULA_ERRORS, FORMULA_HINTS } from "../runtime/messages.js";
import { POPULAR_VARS } from "../runtime/scoring.js";
import type { CompileErrorCode } from "../runtime/types.js";
import { fmt } from "../runtime/util.js";

/** How many allowed names an unknown-name message lists before "외 N개". */
const LISTED = 20;

export interface NameProblem {
  code: CompileErrorCode;
  /** Without the "N번째 글자 근처: " prefix. */
  message: string;
  suggestion?: string;
}

/** Why `name` (a well-formed NAME) is not a variable here. */
export function unknownName(name: string, allowed: readonly string[]): NameProblem {
  // Popular-vote variables without the add-on get their own reason instead of "unknown".
  if ((POPULAR_VARS as readonly string[]).indexOf(name) >= 0) return { code: "F_ADDON_OFF", message: fmt(FORMULA_ERRORS.F_ADDON_OFF, { name }) };
  if ((FUNCTION_NAMES as readonly string[]).indexOf(name) >= 0) {
    return { code: "F_UNKNOWN_NAME", message: fmt(FORMULA_ERRORS.F_UNKNOWN_NAME, { name, hint: fmt(FORMULA_HINTS.call, { name }) }) };
  }
  const suggestion = suggestName(name, allowed);
  const more = allowed.length > LISTED ? ` 외 ${allowed.length - LISTED}개` : "";
  const hint = suggestion ? fmt(FORMULA_HINTS.suggest, { name: suggestion }) : allowed.length > 0 ? fmt(FORMULA_HINTS.list, { list: allowed.slice(0, LISTED).join(", ") + more }) : "";
  return { code: "F_UNKNOWN_NAME", message: fmt(FORMULA_ERRORS.F_UNKNOWN_NAME, { name, hint }), ...(suggestion ? { suggestion } : {}) };
}

/** An unknown function, with a close function name when there is one. */
export function unknownFunction(name: string): NameProblem {
  const suggestion = suggestName(name, FUNCTION_NAMES);
  const hint = suggestion ? fmt(FORMULA_HINTS.suggest, { name: suggestion }) : "";
  return { code: "F_UNKNOWN_FUNCTION", message: fmt(FORMULA_ERRORS.F_UNKNOWN_FUNCTION, { name, hint, list: FUNCTION_NAMES.join(", ") }), ...(suggestion ? { suggestion } : {}) };
}

/** A name written with capitals: the lower-case one when it is allowed, else the closest allowed name. */
export function nameCase(run: string, allowed: readonly string[]): NameProblem {
  const lower = run.toLowerCase();
  const suggestion = allowed.indexOf(lower) >= 0 ? lower : suggestName(lower, allowed);
  const hint = suggestion ? fmt(FORMULA_HINTS.suggest, { name: suggestion }) : "";
  return { code: "F_NAME_CASE", message: fmt(FORMULA_ERRORS.F_NAME_CASE, { run, hint }), ...(suggestion ? { suggestion } : {}) };
}

/**
 * The candidate closest to `name` by OSA distance (adjacent swaps count as one edit), when it is at
 * most max(1, ⌊length / 3⌋) away; ties go to the earlier candidate (design doc 2.9, D9).
 */
export function suggestName(name: string, candidates: readonly string[]): string | null {
  const limit = Math.max(1, Math.floor(name.length / 3));
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const c of candidates) {
    const d = osa(name, c);
    if (d < bestDistance) [best, bestDistance] = [c, d];
  }
  return bestDistance <= limit ? best : null;
}

function osa(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}
