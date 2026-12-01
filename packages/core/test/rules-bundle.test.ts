// The rules bundles (design doc 1.2, 13.3): dist/rules.gs.js (the backend's Rules.gs) and dist/rules.min.js (the
// site's copy) define SHK with the rules only; dist/engine.gs.js defines SHK_ENGINE with the whole runtime. In an
// ES2019 context each gives the same result as Node for every call of test/vectors/rules.json, and selfTest passes.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { gzipSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { buildRuntime } from "../scripts/build-runtime.mjs";
import { es2019Context } from "../scripts/es2019.mjs";
import * as runtime from "../src/runtime/index.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { name: string; version: string };
const { calls } = JSON.parse(readFileSync(new URL("./vectors/rules.json", import.meta.url), "utf8")) as { calls: { fn: string; args: unknown[] }[] };
const RULES_API = ["BUILTIN_CONSENTS", "COND_OPS", "EngineError", "FIELD_MAX_LENGTH", "FORMAT_PRESETS", "TEAM_RULES", "checkApplicantEligibility", "checkFormat", "divisionNeedsReview", "evaluateCondition", "freezeDivision", "hasOwn", "isoToMs", "readConfigShape", "recruitState", "resolveDivision", "roundHalfAway", "selfTest", "teamRuleHolds", "trackWindows", "validateApplication"];

/** A call's result through JSON, or the thrown error's name and code: what crosses out of the bundle. */
function outcome(f: () => unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(f() ?? null));
  } catch (e) {
    return { threw: (e as Error).name, code: (e as { code?: string }).code ?? null };
  }
}

describe("rules bundles", () => {
  let bundles: Record<string, string>;
  const contexts: Record<string, { ctx: vm.Context; global: string }> = {};
  beforeAll(async () => {
    bundles = await buildRuntime({ write: false });
    for (const [name, global] of [["rules.gs.js", "SHK"], ["rules.min.js", "SHK"], ["engine.gs.js", "SHK_ENGINE"]] as const) {
      const ctx = es2019Context();
      vm.runInContext(bundles[name]!, ctx);
      contexts[name] = { ctx, global };
    }
  });

  it("start with a banner naming the bundle and the kit version", () => {
    expect(bundles["rules.gs.js"]!.split("\n")[0]).toBe(`// ${pkg.name} rules v${pkg.version}. Generated from src/runtime by scripts/build-runtime.mjs; do not edit.`);
    expect(bundles["rules.min.js"]!.split("\n")[0]).toBe(`// ${pkg.name} rules v${pkg.version}. Generated from src/runtime by scripts/build-runtime.mjs; do not edit.`);
    expect(bundles["engine.gs.js"]!.split("\n")[0]).toBe(`// ${pkg.name} engine v${pkg.version}. Generated from src/runtime by scripts/build-runtime.mjs; do not edit.`);
  });

  it("put only the rules in SHK, and everything in SHK_ENGINE", () => {
    for (const name of ["rules.gs.js", "rules.min.js"]) {
      const keys = vm.runInContext("Object.keys(SHK).sort()", contexts[name]!.ctx) as string[];
      expect(keys, name).toEqual([...RULES_API].sort());
    }
    const engine = vm.runInContext("Object.keys(SHK_ENGINE)", contexts["engine.gs.js"]!.ctx) as string[];
    expect(engine).toEqual(expect.arrayContaining([...RULES_API, "evaluate", "computeTeamScores", "assignPrizes"]));
    expect(bundles["rules.gs.js"]).not.toMatch(/computeTeamScores|FUNCTIONS/);
  });

  it("pass selfTest in an ES2019 context", () => {
    for (const { ctx, global } of Object.values(contexts)) expect(JSON.parse(vm.runInContext(`JSON.stringify(${global}.selfTest())`, ctx))).toEqual({ ok: true, failures: [] });
  });

  it("give Node's result for every shared call", () => {
    expect(calls.length).toBeGreaterThan(20);
    for (const call of calls) {
      const node = outcome(() => (runtime as unknown as Record<string, (...a: unknown[]) => unknown>)[call.fn]!(...structuredClone(call.args)));
      for (const [name, { ctx, global }] of Object.entries(contexts)) {
        ctx.input = JSON.stringify(call);
        const inside = JSON.parse(
          vm.runInContext(
            `(function () { var c = JSON.parse(input); try { var r = ${global}[c.fn].apply(null, c.args); return JSON.stringify(r === undefined ? null : r); } catch (e) { return JSON.stringify({ threw: e.name, code: e.code || null }); } })()`,
            ctx,
          ) as string,
        );
        expect(inside, `${name}: ${call.fn}`).toEqual(node);
      }
    }
  });

  it("keep the site copy within its first-screen share: rules.min.js gzip ≤ 10,000 B (design doc 12)", () => {
    expect(gzipSync(bundles["rules.min.js"]!).length).toBeLessThanOrEqual(10_000);
  });
});
