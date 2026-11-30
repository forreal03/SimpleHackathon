// describeEvent: the computed views MCP event_get returns (SPEC 12.1).
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KIT_VERSION } from "../src/build/event-json.js";
import { checkFile } from "../src/config/check.js";
import { describeEvent, leafWeights, placeScoring } from "../src/describe/event.js";
import { buildExample } from "./examples.js";
import { group, leaf } from "./helpers.js";

describe("describeEvent", () => {
  it("reference example: leaf shares, formula, timeline in time order, add-ons on", () => {
    const { config, eventJson } = buildExample("reference");
    const view = describeEvent(config);
    expect(view.event).toEqual({ id: "example-2027", name: "Example Hackathon 2027", timezone: "Asia/Seoul" });
    expect(view.kit_version).toBe(KIT_VERSION);
    expect(view.public_hash).toBe(eventJson.config_hash);
    expect(view.tracks.map((t) => t.id)).toEqual(["assignment", "hackathon"]);

    const hack = view.tracks.find((t) => t.id === "hackathon")!;
    expect(hack.places).toHaveLength(1);
    const place = hack.places[0]!;
    expect(place).toMatchObject({ track: "hackathon", division: null, max_total: 100, method: "formula", tie_break: ["judge", "crit.arch"], precision: 2 });
    expect(place.leaves.map((l) => [l.key, l.max_points, l.share])).toEqual([
      ["idea", 25, 25],
      ["done", 25, 25],
      ["ux", 25, 25],
      ["arch", 25, 25],
    ]);

    const times = view.timeline.map((e) => Date.parse(e.at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(view.timeline[0]).toMatchObject({ what: "모집 시작", path: "schedule.recruit.open" });
    expect(view.timeline.filter((e) => e.track === "assignment").map((e) => e.what)).toEqual(["트랙 제출 마감", "투표 시작", "투표 마감"]);
    expect(view.addons.map((a) => a.id)).toEqual(["github_ops", "popular_vote"]);
  });

  it("company example: one place per division, the intern override applies only there", () => {
    const { config } = buildExample("company");
    const main = describeEvent(config).tracks.find((t) => t.id === "main")!;
    expect(main.division_mode).toBe("auto");
    expect(main.divisions.map((d) => [d.id, d.team_rule])).toEqual([
      ["intern", "all_members"],
      ["staff", "all_members"],
    ]);
    expect(main.places.map((p) => [p.division, p.method, p.tie_break])).toEqual([
      ["intern", "weighted_sum", ["crit.idea", "judge"]],
      ["staff", "weighted_sum", ["judge"]],
    ]);
    // results_at: off is not a time.
    expect(describeEvent(config).timeline.some((e) => e.path === "schedule.results_at")).toBe(false);
  });

  it("weights multiply down the tree and shares are of max_total", () => {
    const criteria = [leaf("tech", 40), group("product", [leaf("problem", 10), leaf("novelty", 15)], 2)];
    const leaves = leafWeights(criteria, 90);
    expect(leaves.map((l) => [l.path.join("."), l.weight, l.max_points, l.share])).toEqual([
      ["tech", 1, 40, 44.4],
      ["product.problem", 2, 20, 22.2],
      ["product.novelty", 2, 30, 33.3],
    ]);
    expect(leafWeights([leaf("a", 0)], 0)[0]!.share).toBe(0);
  });

  it("an override replaces only what it sets, and a later override wins", () => {
    const { config } = buildExample("company");
    const scoring = {
      ...config.scoring,
      overrides: [
        { when: { track: "main" }, precision: 1 },
        { when: { track: "main", division: "staff" }, precision: 3, formula: "judge" },
      ],
    } as typeof config.scoring;
    expect(placeScoring(scoring, "main", "intern")).toMatchObject({ precision: 1, method: "weighted_sum" });
    expect(placeScoring(scoring, "main", "staff")).toMatchObject({ precision: 3, method: "formula", formula: "judge" });
  });
});

describe("MCP 0.1.0 event.yaml", () => {
  it("is reported once as SCHEMA V010_FORMAT instead of a list of unknown keys", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "core-v010-"));
    const file = path.join(dir, "event.yaml");
    writeFileSync(file, "event_id: old-event\ngithub: { org: some-org }\nroster: { source: local }\n");
    const { config, diagnostics } = checkFile(file);
    expect(config).toBeNull();
    expect(diagnostics).toEqual([expect.objectContaining({ id: "SCHEMA", code: "V010_FORMAT", severity: "error" })]);
  });
});
