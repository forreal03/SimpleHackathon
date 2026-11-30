import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { configJsonSchema, layerSchema } from "../src/config/json-schema.js";
import { PRESETS_DIR } from "../src/config/load.js";
import { EXAMPLES } from "./examples.js";

const repo = path.resolve(import.meta.dirname, "..", "..", "..");
const profileOf = (event: string) => {
  const home = path.dirname(path.dirname(path.dirname(event)));
  const ref = String(YAML.parse(readFileSync(event, "utf8")).extends).replace(/^profile:/, "");
  return path.join(home, "profiles", `${ref}.yaml`);
};

describe("layerSchema and configJsonSchema (design doc 8.9)", () => {
  it("accepts every layer file of the examples and the bundled presets", () => {
    const files = [
      ...Object.values(EXAMPLES).flatMap((e) => [e, profileOf(e)]),
      ...["standard-2track", "single-track", "university-students", "company-internal"].map((p) => path.join(PRESETS_DIR, `${p}.yaml`)),
    ];
    for (const file of files) {
      const parsed = layerSchema.safeParse(YAML.parse(readFileSync(file, "utf8")));
      expect(parsed.success ? [] : parsed.error.issues, path.relative(repo, file)).toEqual([]);
    }
  });

  it("takes partial layers with merge directives, null deletion and append", () => {
    const layer = {
      schema: 2,
      kind: "event",
      intake: { fields: { add: [{ key: "학과", type: "text" }], remove: ["연락처"] }, eligibility: { append: [{ when: {}, message: "x" }] } },
      scoring: { criteria: { update: [{ key: "idea", max: 30 }] } },
      site: { logo: null },
      addons: { popular_vote: { enabled: true } },
    };
    const parsed = layerSchema.safeParse(layer);
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
  });

  it("refuses unknown top-level keys, unknown add-ons and a missing header", () => {
    expect(layerSchema.safeParse({ schema: 2, kind: "event", nope: 1 }).success).toBe(false);
    expect(layerSchema.safeParse({ schema: 2, kind: "event", addons: { nope: { enabled: true } } }).success).toBe(false);
    expect(layerSchema.safeParse({ kind: "event" }).success).toBe(false);
  });

  it("is deterministic JSON Schema 2020-12 with the resource id", async () => {
    const schema = configJsonSchema();
    expect(schema.$id).toBe("hackathon://schema/event");
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(JSON.stringify(configJsonSchema())).toBe(JSON.stringify(schema));
    await expect(`${JSON.stringify(schema, null, 2)}\n`).toMatchFileSnapshot("__snapshots__/event.schema.json");
  });
});

describe("formulaReference (design doc 2.12)", () => {
  it("lists every function, the limits, warning texts and examples that compile", async () => {
    const { formulaReference } = await import("../src/formula/reference.js");
    const { compileFormula } = await import("../src/formula/parse.js");
    const ref = formulaReference();
    expect(ref.functions.map((f) => f.name)).toEqual(["min", "max", "sum", "avg", "abs", "sqrt", "round", "floor", "ceil", "clamp", "if"]);
    expect(ref.functions.find((f) => f.name === "min")!.arity).toEqual([1, null]);
    expect(ref.limits.length).toBe(500);
    expect(ref.warnings.map((w) => w.code)).toEqual(["DIV0", "SQRT_NEG", "NONFINITE"]);
    const vars = ["judge", "judges", "max_total", "crit.done", "votes", "avg_votes"];
    for (const e of ref.examples) expect(compileFormula(e.source, vars).ok, e.source).toBe(true);
    expect(JSON.stringify(formulaReference())).toBe(JSON.stringify(ref));
  });
});
