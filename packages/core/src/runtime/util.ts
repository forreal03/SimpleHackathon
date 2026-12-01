// Small helpers for the runtime modules (ES2019, no platform APIs).
import { EngineError } from "./errors.js";
import { ENGINE_MESSAGES } from "./messages.js";

/** Own-property check that ignores the prototype chain (`constructor`, `__proto__`, `toString`). */
export function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** Names no id or key may take (design doc 0.2, D86); another table than the formula's forbidden parts. */
const FORBIDDEN_KEYS: readonly string[] = ["constructor", "prototype", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString"];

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

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{3}))?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;

/** Days in a month of the proleptic Gregorian calendar, without Date. */
export function daysInMonth(y: number, m: number): number {
  if (m === 2) return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

/**
 * An Iso time (design doc 0.2: date, time, seconds and milliseconds optional, then Z or ±HH:mm) as UTC epoch
 * milliseconds, computed with integers (days from civil) instead of Date. A string that breaks the rule is E_INPUT.
 */
export function isoToMs(iso: string): number {
  const m = typeof iso === "string" ? ISO_RE.exec(iso) : null;
  const n = (i: number): number => (m && m[i] ? Number(m[i]) : 0);
  const offset = m && m[8] ? (m[8] === "-" ? -1 : 1) * (n(9) * 60 + n(10)) : 0;
  if (!m || n(2) < 1 || n(2) > 12 || n(3) < 1 || n(3) > daysInMonth(n(1), n(2)) || n(4) > 23 || n(5) > 59 || n(6) > 59 || n(9) > 23 || n(10) > 59) {
    throw new EngineError("E_INPUT", ["time", ENGINE_MESSAGES.ISO]);
  }
  const y = n(1) - (n(2) <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (n(2) + (n(2) > 2 ? -3 : 9)) + 2) / 5) + n(3) - 1;
  const days = era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
  return ((days * 24 + n(4)) * 60 + n(5) - offset) * 60000 + n(6) * 1000 + n(7);
}
