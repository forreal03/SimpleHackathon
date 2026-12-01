// SPEC 13.4: MCP source 6,000 lines including new features, counted as code lines (contract 0.2: not empty after
// trimming, not starting with //, /* or *) of packages/mcp/src. Build and test scripts are not published and do not count.
// Like core, the words the tools show (src/text.ts) are data outside the count and must hold no functions or branches.
// CEILING is today's count as a ratchet: lower it when the code shrinks, never raise it.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const MAX_CODE_LINES = 6000;
const CEILING = 5590;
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
  it(`keeps packages/mcp/src within ${CEILING} code lines (SPEC ${MAX_CODE_LINES})`, () => {
    const total = files(SRC)
      .filter((f) => !DATA_FILES.includes(f))
      .reduce((n, f) => n + codeLines(readFileSync(f, "utf8")), 0);
    expect(total).toBeGreaterThan(1000);
    expect(total).toBeLessThanOrEqual(CEILING);
    expect(CEILING).toBeLessThanOrEqual(MAX_CODE_LINES);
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
