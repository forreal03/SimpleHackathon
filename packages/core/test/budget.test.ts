// Size budgets (SPEC 13.4, core contract 12, [D64]) as a ratchet: each group may not grow past its ceiling.
// Where today is over the SPEC budget the ceiling is today's count, and M2 lowers it to the SPEC value when it
// rewrites the engine (the formula engine is there; division runtime 200 and site core JS 1,200 are not yet).
// A code line (contract 0.2) is a line that is not empty after trimming and does not start with //, /* or *.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (f: string) => readFileSync(path.join(repo, f), "utf8");

function codeLines(text: string): number {
  return text.split("\n").map((l) => l.trim()).filter((l) => l && !/^(\/\/|\/\*|\*)/.test(l)).length;
}

interface Group {
  name: string;
  files: string[];
  /** Today's count. Lower it when the code shrinks; never raise it. */
  ceiling: number;
  /** The SPEC budget the ceiling is heading for. */
  spec: number;
}

const GROUPS: Group[] = [
  {
    name: "수식 엔진 (SPEC 13.4)",
    files: [
      "packages/core/src/formula/parse.ts",
      "packages/core/src/runtime/formula/ast.ts",
      "packages/core/src/runtime/formula/validate.ts",
      "packages/core/src/runtime/formula/evaluate.ts",
    ],
    ceiling: 400,
    spec: 400,
  },
  {
    name: "수식 보조 도구 (core contract 12)",
    files: ["packages/core/src/formula/diagnose.ts"],
    ceiling: 450,
    spec: 450,
  },
  {
    name: "부문 판정 runtime (SPEC 13.4)",
    files: ["packages/core/src/runtime/conditions.ts", "packages/core/src/runtime/divisions.ts"],
    ceiling: 200,
    spec: 200,
  },
  {
    name: "신청서·제출 검사 (core contract 12)",
    files: ["packages/core/src/runtime/intake.ts"],
    ceiling: 180,
    spec: 180,
  },
  {
    // Everything the rules entry (src/runtime/rules.ts) reaches, without the data files. Keep in step with its imports.
    name: "rules 번들 전체 (core contract 12)",
    files: ["rules.ts", "util.ts", "errors.ts", "conditions.ts", "divisions.ts", "intake.ts", "schedule.ts", "config-shape.ts", "selftest.ts"].map((f) => `packages/core/src/runtime/${f}`),
    ceiling: 650,
    spec: 650,
  },
  {
    name: "사이트 core JS (SPEC 11.6)",
    files: ["packages/forms/site/assets/app.js"],
    ceiling: 1272,
    spec: 1200,
  },
];

/** Files the contract treats as data (outside the budget), so they must hold no code. */
const DATA_FILES = ["packages/core/src/runtime/messages.ts", "packages/core/src/runtime/types.ts", "packages/core/src/runtime/selftest-vectors.ts"];

/** The source without comments and string or template literals, so only code is left to search. */
function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "")
    .replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
}

describe("size budgets (ratchet)", () => {
  for (const g of GROUPS) {
    it(`${g.name}: at most ${g.ceiling} code lines`, () => {
      const n = g.files.reduce((sum, f) => sum + codeLines(read(f)), 0);
      expect(n, `${g.files.join(" + ")} has ${n} code lines`).toBeLessThanOrEqual(g.ceiling);
      expect(g.ceiling).toBeGreaterThanOrEqual(g.spec);
    });
  }

  it("data files hold no functions or branches", () => {
    const present = DATA_FILES.filter((f) => existsSync(path.join(repo, f)));
    expect(present.length).toBeGreaterThan(0);
    for (const f of present) {
      const code = codeOnly(read(f));
      expect(code, `${f}: function`).not.toMatch(/\bfunction\b|=>/);
      expect(code, `${f}: if/switch`).not.toMatch(/\b(if|switch)\s*\(/);
      // a ternary "?" (not "?:" of an optional property, "?." or "??")
      expect(code, `${f}: ternary`).not.toMatch(/\?(?![:.?])/);
    }
  });

  it("counts code lines as the contract defines them", () => {
    expect(codeLines("a\n\n  // c\n/* d\n * e\n */\n  b // f\n")).toBe(2);
  });
});
