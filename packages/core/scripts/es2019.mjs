// A vm context with the ES2019 surface Apps Script is assumed to have (design doc 0.1 #2, 13.3): a fresh
// context still carries Node's newer built-ins, so a runtime that used them would pass parity in Node and
// fail on Apps Script. Used by core's bundle tests and by the backend harness (packages/backend/test/harness).
import vm from "node:vm";

/** Built-ins newer than ES2019 that the runtime and the backend may not use. */
export const AFTER_ES2019 = [
  "Object.hasOwn",
  "Object.groupBy",
  "Map.groupBy",
  "Array.prototype.at",
  "Array.prototype.findLast",
  "Array.prototype.findLastIndex",
  "Array.prototype.toSorted",
  "Array.prototype.toReversed",
  "Array.prototype.toSpliced",
  "Array.prototype.with",
  "String.prototype.replaceAll",
  "String.prototype.matchAll",
  "String.prototype.at",
  "Promise.allSettled",
  "Promise.any",
  "globalThis.BigInt",
  "globalThis.WeakRef",
  "globalThis.FinalizationRegistry",
  "globalThis.AggregateError",
];

/** A new context with `globals` set and the built-ins above deleted. */
export function es2019Context(globals = {}) {
  const ctx = vm.createContext({ ...globals });
  vm.runInContext(AFTER_ES2019.map((name) => `delete ${name};`).join("\n"), ctx);
  return ctx;
}
