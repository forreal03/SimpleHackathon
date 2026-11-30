// Small helpers for the runtime modules (ES2019, no platform APIs).
import { EngineError } from "./errors.js";
import { ENGINE_MESSAGES } from "./messages.js";

/** Own-property check that ignores the prototype chain (`constructor`, `__proto__`, `toString`). */
export function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** Names no id or key may take (design doc 0.2, D86); another table than the formula's forbidden parts. */
export const FORBIDDEN_KEYS: readonly string[] = ["constructor", "prototype", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString"];

/** A team or person id of design doc 0.2: no `@` or `.`, so an email can never be one. */
export function isId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value) && value.slice(0, 2) !== "__" && FORBIDDEN_KEYS.indexOf(value) < 0;
}

/** Fills `{name}` placeholders of a messages.ts template; a placeholder without a value stays empty. */
export function fmt(template: string, args: Readonly<Record<string, string | number>> = {}): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => (hasOwn(args, key) ? String(args[key]) : ""));
}

/** Short, inert description of an untrusted value for messages. */
export function show(value: unknown): string {
  if (typeof value === "string") return value.length > 40 ? `${JSON.stringify(value.slice(0, 40))}…` : JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null || value === undefined) return String(value);
  return Array.isArray(value) ? "배열" : typeof value === "object" ? "객체" : typeof value;
}

/**
 * Rounds to `digits` (0–6) decimal places, halves away from zero (design doc 2.7): round(-2.5) = -3.
 * The value is first written with 15 significant digits, which clears binary error (0.03 * 7.5 =
 * 0.22499999999999998 rounds to 0.23), then shifted through its decimal form. Values of 1e15 and up,
 * and non-finite ones, come back as they are. Never returns -0. The formula function `round` and
 * every `precision` use this.
 */
export function roundHalfAway(x: number, digits: number): number {
  if (!(Number.isInteger(digits) && digits >= 0 && digits <= 6)) throw new EngineError("E_INPUT", ["digits", ENGINE_MESSAGES.ROUND_DIGITS]);
  if (!Number.isFinite(x) || x === 0) return x === 0 ? 0 : x;
  const a = Math.abs(x);
  if (a >= 1e15) return x;
  const y = shift(Math.round(shift(Number(a.toPrecision(15)), digits)), -digits);
  return x < 0 && y !== 0 ? -y : y;
}

/** x × 10^by without binary rounding error: rewrites the exponent of x's decimal form. */
function shift(x: number, by: number): number {
  const [mantissa, exponent = "0"] = String(x).split("e");
  return Number(`${mantissa}e${Number(exponent) + by}`);
}
