// google_preflight (SPEC 8.4 step 1, PROV-1, PROV-8, PROV-11): the Tier it recommends and the person's steps for each
// state of the fake clasp, and clasp's failures told apart by their text.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rmSync } from "node:fs";
import { classify, excerptOf } from "../src/google/clasp.js";
import { googlePreflight, TIER0_TEMPLATE_URL } from "../src/google/preflight.js";
import { fakeClasp } from "./google-fakes.js";
import { exampleHome } from "./v2-helpers.js";
// @ts-expect-error: plain .mjs test helper without type declarations
import { FAILURES } from "./fake-clasp.mjs";

const npx = async () => "11.6.2";
let home: string;
beforeEach(() => {
  home = exampleHome();
  process.env.HACKATHON_OPS_HOME = home;
});
afterEach(() => {
  delete process.env.HACKATHON_OPS_HOME;
  rmSync(home, { recursive: true, force: true });
});

describe("google_preflight", () => {
  it("recommends Tier 1 and is ready when clasp is logged in", async () => {
    const clasp = fakeClasp();
    const out = await googlePreflight("example-2027", { clasp: clasp.runner, npx });
    expect(out).toMatchObject({ recommended_tier: 1, ready: true, checks: { npx: "found", clasp: { downloaded: true, logged_in: true, problem: null }, workspace_policy: "not seen" } });
    expect(clasp.calls).toEqual([["show-authorized-user"]]);
    expect(JSON.stringify(out)).not.toContain("owner@example.com");
    expect(out.human_steps.map((s) => s.frequency)).toEqual(["once per organization", "once per Google account", "once per PC", "once per backend, again when its scopes grow"]);
    expect(out.human_steps[0]!.links).toContain("https://console.cloud.google.com/auth/clients");
    expect(out.human_steps[1]!.links).toEqual(["https://script.google.com/home/usersettings"]);
    expect(out).not.toHaveProperty("admin_request");
  });

  it.each([
    ["not_downloaded", { downloaded: false, logged_in: null }, true, /263 MB/],
    ["not_logged_in", { downloaded: true, logged_in: false }, false, null],
    ["api_disabled", { downloaded: true, logged_in: null }, false, /API is off/],
  ] as const)("keeps Tier 1 when clasp says %s, with the step that is left", async (fail, clasp, notReady, note) => {
    const out = await googlePreflight(undefined, { clasp: fakeClasp(fail).runner, npx });
    expect(out.recommended_tier).toBe(1);
    expect(out.ready).toBe(false);
    if (fail !== "not_downloaded") expect(out.checks.clasp).toMatchObject(clasp);
    else expect(out.checks.clasp).toMatchObject({ downloaded: false, problem: "not_downloaded" });
    if (note) expect(out.notes.join("\n")).toMatch(note);
    if (fail === "api_disabled") expect(out.human_steps[1]!.done).toBe(false);
    if (fail === "not_logged_in") expect(out.human_steps[2]!.done).toBe(false);
    expect(notReady || fail === "not_logged_in" || fail === "api_disabled").toBe(true);
  });

  it("recommends Tier 0 with an admin request when Workspace policy blocks clasp", async () => {
    const out = await googlePreflight(undefined, { clasp: fakeClasp("policy").runner, npx });
    expect(out).toMatchObject({ recommended_tier: 0, ready: false, checks: { workspace_policy: "blocked" } });
    expect(out.admin_request).toMatch(/관리자님께[\s\S]*clasp[\s\S]*모든 사용자/);
    expect(out.notes.join("\n")).toMatch(/personal Google account/);
    // The kit's template is public (owner approval 2026-12-06): the Tier 0 step copies it and deploys from its editor.
    expect(TIER0_TEMPLATE_URL).toMatch(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]{25,}\/copy$/);
    expect(out.template).toEqual({ tier0_url: TIER0_TEMPLATE_URL, published: true });
    expect(out.human_steps[1]!.step).toContain(TIER0_TEMPLATE_URL!);
    expect(out.human_steps[1]!.step).toMatch(/Make a copy[\s\S]*Extensions › Apps Script[\s\S]*Anyone[\s\S]*\/exec/);
    expect(out.notes.join("\n")).not.toMatch(/not published/);
  });

  it("recommends Tier 0 without npx and never runs clasp", async () => {
    const clasp = fakeClasp();
    const out = await googlePreflight(undefined, { clasp: clasp.runner, npx: async () => null });
    expect(out).toMatchObject({ recommended_tier: 0, checks: { npx: "missing", clasp: { problem: "no_npx", downloaded: false } } });
    expect(clasp.calls).toEqual([]);
    expect(out.notes.join("\n")).toMatch(/Install Node 22\.13 or later/);
  });

  it("says what it cannot tell, with an excerpt that hides emails and tokens", async () => {
    const out = await googlePreflight(undefined, { clasp: fakeClasp("Something odd for someone@example.com with ya29.abcDEF").runner, npx });
    expect(out.checks.clasp).toMatchObject({ problem: "unknown", logged_in: null });
    expect(out.checks.clasp.excerpt).toContain("***@***");
    expect(JSON.stringify(out)).not.toMatch(/someone@|ya29\.abc/);
  });
});

describe("clasp failures by text", () => {
  it("tells the fake clasp's messages apart", () => {
    for (const [kind, text] of Object.entries(FAILURES as Record<string, string>)) expect(classify(text), kind).toBe(kind);
    expect(classify("TypeError: x is undefined")).toBe("unknown");
    expect(excerptOf("a\nb\nc\nd")).toBe("b / c / d");
  });
});
