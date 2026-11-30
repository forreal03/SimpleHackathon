// canonical, hashOf and diffConfigs (contract 11.4, 11.5).
import { describe, expect, it } from "vitest";
import { canonical, diffConfigs, hashOf } from "../src/build/diff.js";
import { buildExample } from "./examples.js";

describe("canonical and hashOf", () => {
  it("sorts keys in UTF-16 order at every level, integer-like keys too", () => {
    expect(canonical({ b: 1, a: { "10": true, "2": null, x: [3, { d: 1, c: 2 }] } })).toBe('{"a":{"10":true,"2":null,"x":[3,{"c":2,"d":1}]},"b":1}');
  });

  it("drops undefined keys and writes -0 as 0", () => {
    expect(canonical({ a: undefined, b: -0, c: "é" })).toBe('{"b":0,"c":"é"}');
  });

  it("gives 16 hex characters that do not depend on key order", () => {
    expect(hashOf({ a: 1, b: 2 })).toMatch(/^[0-9a-f]{16}$/);
    expect(hashOf({ a: 1, b: 2 })).toBe(hashOf({ b: 2, a: 1 }));
    expect(hashOf({ a: 1 })).not.toBe(hashOf({ a: 2 }));
  });
});

describe("diffConfigs", () => {
  it("replaces the root when there is nothing before", () => {
    expect(diffConfigs(null, { a: 1 })).toEqual([{ op: "replace", path: "", value: { a: 1 } }]);
  });

  it("adds, removes and replaces in path order", () => {
    const before = { a: 1, b: { c: 1, d: 2 }, list: [1, 2], gone: true };
    const after = { a: 1, b: { c: 5, e: 3 }, list: [1, 2, 3], new: "x" };
    expect(diffConfigs(before, after)).toEqual([
      { op: "replace", path: "/b/c", value: 5 },
      { op: "remove", path: "/b/d" },
      { op: "add", path: "/b/e", value: 3 },
      { op: "remove", path: "/gone" },
      { op: "replace", path: "/list", value: [1, 2, 3] },
      { op: "add", path: "/new", value: "x" },
    ]);
  });

  it("follows arrays of the same length index by index and escapes ~ and /", () => {
    expect(diffConfigs({ l: [{ k: 1 }, { k: 2 }], "a/b~c": 1 }, { l: [{ k: 1 }, { k: 3 }], "a/b~c": 2 })).toEqual([
      { op: "replace", path: "/a~1b~0c", value: 2 },
      { op: "replace", path: "/l/1/k", value: 3 },
    ]);
  });

  it("is empty for equal configs and sees a formula change", () => {
    const { config } = buildExample("reference");
    expect(diffConfigs(config, structuredClone(config))).toEqual([]);
    const changed = structuredClone(config);
    changed.scoring.formula = "judge";
    expect(diffConfigs(config, changed)).toEqual([{ op: "replace", path: "/scoring/formula", value: "judge" }]);
  });
});
