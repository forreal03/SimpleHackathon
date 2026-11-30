// SPEC 13.4: MCP source 6,000 lines including new features, counted as code lines (contract 0.2: not empty after
// trimming, not starting with //, /* or *) of packages/mcp/src. Build and test scripts are not published and do not count.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const MAX_CODE_LINES = 6000;

const codeLines = (text: string) => text.split("\n").map((l) => l.trim()).filter((l) => l && !/^(\/\/|\/\*|\*)/.test(l)).length;
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : d.name.endsWith(".ts") ? [path.join(dir, d.name)] : []));

describe("MCP size budget (SPEC 13.4)", () => {
  it(`keeps packages/mcp/src within ${MAX_CODE_LINES} code lines`, () => {
    const total = files(SRC).reduce((n, f) => n + codeLines(readFileSync(f, "utf8")), 0);
    expect(total).toBeGreaterThan(1000);
    expect(total).toBeLessThanOrEqual(MAX_CODE_LINES);
  });
});
