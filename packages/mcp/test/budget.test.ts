// SPEC 13.4: MCP source counted as code lines (contract 0.2: not empty after trimming, not starting with //, /* or *)
// of packages/mcp/src. Build and test scripts are not published and do not count. Like core, the words the tools show
// (src/text.ts) are data outside the count and must hold no functions or branches.
// From 0.4.0 each area has a ceiling (2026-12-02 owner decision: at most 8,000 in all, areas measured, the total is
// their sum). A file belongs to the first area whose prefix matches its path under src/; a new file must match one.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const OWNER_LIMIT = 8000;
const AREAS: { name: string; ceiling: number; prefixes: string[] }[] = [
  { name: "Google·백엔드", ceiling: 1300, prefixes: ["google/", "backend/", "roster/sources.ts", "ops/rostersource.ts"] },
  { name: "GitHub", ceiling: 2650, prefixes: ["github/", "repos/", "apps/", "roster/", "ops/apps.ts", "ops/schedule.ts", "tools/github.ts", "tools/apps.ts", "plans/"] },
  { name: "계획·반영본", ceiling: 1650, prefixes: ["event/", "site/", "tools/event.ts"] },
  { name: "설정·마법사", ceiling: 800, prefixes: ["config/", "setup/", "tools/setup.ts"] },
  { name: "공통", ceiling: 1350, prefixes: ["index.ts", "paths.ts", "server.ts", "text.ts", "lib/", "state/", "ops/", "tools/"] },
];
/** Plans that are not GitHub's: they go to 계획·반영본 although plans/ is GitHub's prefix. */
const PLAN_FILES = ["plans/engine.ts", "plans/common.ts", "plans/backend.ts", "plans/init.ts", "plans/notice.ts"];
const areaOf = (rel: string) => (PLAN_FILES.includes(rel) ? AREAS[2]! : AREAS.find((a) => a.prefixes.some((p) => rel.startsWith(p))));
const DATA_FILES = [path.join(SRC, "text.ts")];

const codeLines = (text: string) => text.split("\n").map((l) => l.trim()).filter((l) => l && !/^(\/\/|\/\*|\*)/.test(l)).length;
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : d.name.endsWith(".ts") ? [path.join(dir, d.name)] : []));
/** The source without comments and string or template literals, so only code is left to search. */
const codeOnly = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "")
    .replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');

describe("MCP size budget (SPEC 13.4)", () => {
  const counts = new Map<string, number>();
  for (const f of files(SRC).filter((f) => !DATA_FILES.includes(f))) {
    const rel = path.relative(SRC, f).split(path.sep).join("/");
    const area = areaOf(rel);
    if (!area) throw new Error(`${rel} belongs to no budget area; add it to AREAS (SPEC 13.4)`);
    counts.set(area.name, (counts.get(area.name) ?? 0) + codeLines(readFileSync(f, "utf8")));
  }

  for (const area of AREAS) {
    it(`keeps ${area.name} within ${area.ceiling} code lines`, () => {
      expect(counts.get(area.name) ?? 0).toBeLessThanOrEqual(area.ceiling);
    });
  }

  it(`keeps packages/mcp/src within the sum of the area ceilings and the owner's limit of ${OWNER_LIMIT}`, () => {
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    const ceilings = AREAS.reduce((n, a) => n + a.ceiling, 0);
    expect(total).toBeGreaterThan(1000);
    expect(total).toBeLessThanOrEqual(ceilings);
    expect(ceilings).toBe(7750);
    expect(ceilings).toBeLessThanOrEqual(OWNER_LIMIT);
  });

  it("data files hold no functions or branches", () => {
    for (const f of DATA_FILES) {
      const code = codeOnly(readFileSync(f, "utf8"));
      expect(code, `${f}: function`).not.toMatch(/\bfunction\b|=>/);
      expect(code, `${f}: if/switch`).not.toMatch(/\b(if|switch)\s*\(/);
      expect(code, `${f}: ternary`).not.toMatch(/\?(?![:.?])/);
    }
  });
});
