// Canonical JSON, hashes and the config diff of a plan (design doc 11.4, 11.5).
import { createHash } from "node:crypto";

/**
 * Canonical JSON (contract 11.4, [D97]): object keys in UTF-16 order at every level, arrays in order, no
 * whitespace, keys whose value is undefined left out, -0 written as 0. Written directly instead of through
 * JSON.stringify of a sorted object, which would put integer-like keys ("2", "10") first in numeric order.
 */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number") return Object.is(value, -0) ? "0" : JSON.stringify(value);
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonical(v))).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
}

/** sha256 of canonical(value), the first 16 hex characters (contract 11.4). */
export function hashOf(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex").slice(0, 16);
}

/** One RFC 6902 operation. Only add, remove and replace are made. */
export interface JsonPatchOp {
  op: "add" | "remove" | "replace";
  /** RFC 6901 pointer ("~" as "~0", "/" as "~1"); "" is the whole document. */
  path: string;
  value?: unknown;
}

/**
 * The patch that turns `before` into `after` (contract 11.5), deterministic: object keys in UTF-16 order, a
 * removed key is `remove`, a new key `add`, a changed value is followed down. Arrays of the same length are
 * compared index by index; otherwise the whole array is replaced, so no operation shifts indexes. With no
 * `before` the patch is one `replace` of the root. Keys whose value is undefined count as absent.
 */
export function diffConfigs(before: unknown, after: unknown): JsonPatchOp[] {
  if (before === null || before === undefined) return [{ op: "replace", path: "", value: after }];
  const out: JsonPatchOp[] = [];
  walk(before, after, "", out);
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const present = (obj: Record<string, unknown>, key: string) => Object.hasOwn(obj, key) && obj[key] !== undefined;
const pointer = (key: string | number) => `/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`;

function walk(a: unknown, b: unknown, path: string, out: JsonPatchOp[]): void {
  if (canonical(a) === canonical(b)) return;
  if (isObject(a) && isObject(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const key of keys) {
      const at = path + pointer(key);
      if (!present(b, key)) {
        if (present(a, key)) out.push({ op: "remove", path: at });
      } else if (!present(a, key)) out.push({ op: "add", path: at, value: b[key] });
      else walk(a[key], b[key], at, out);
    }
    return;
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    a.forEach((item, i) => walk(item, b[i], path + pointer(i), out));
    return;
  }
  out.push({ op: "replace", path, value: b });
}
