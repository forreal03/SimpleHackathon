// The string tables (SITE-12): every language has the same keys and placeholders, and no value is empty.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

const table = (lang) => JSON.parse(readFileSync(new URL(`../i18n/${lang}.json`, import.meta.url), "utf8"));
const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

it("ko and en have the same keys, the same placeholders and no empty value", () => {
  const ko = table("ko");
  const en = table("en");
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ko).sort());
  for (const [key, value] of Object.entries(ko)) {
    assert.ok(value.trim() && en[key].trim(), key);
    assert.deepEqual(placeholders(en[key]), placeholders(value), key);
  }
});
