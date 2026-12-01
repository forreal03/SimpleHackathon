// The Google side for unit tests: the built backend in the Apps Script harness behind the fake web app, with fetch to
// script.google.com and script.googleusercontent.com sent there (like test/e2e/preload.mjs does for the bundle), and
// the fake clasp as a ClaspRunner. Test-only; the server has no setting that moves these addresses.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { vi } from "vitest";
import { ClaspError, classify, excerptOf, type ClaspRunner } from "../src/google/clasp.js";
// @ts-expect-error: plain .mjs test helpers without type declarations
import { backend, codeFromDialog } from "../../backend/test/helpers.mjs";
// @ts-expect-error: plain .mjs test helper without type declarations
import { startFakeWebapp } from "../../backend/test/fake-webapp.mjs";
// @ts-expect-error: plain .mjs test helper without type declarations
import { createGas } from "../../backend/test/harness/index.mjs";
// @ts-expect-error: plain .mjs test helper without type declarations
import { readState, run, writeState } from "./fake-clasp.mjs";

export const DEPLOYMENT = "AKfycb-test-deployment-0001";
export const WEB_APP = `https://script.google.com/macros/s/${DEPLOYMENT}/exec`;

/** A tab of the harness's spreadsheet, as far as the tests touch it. */
export interface FakeTab {
  appendRow(values: string[]): void;
  getDataRange(): { getValues(): string[][] };
}

/** A Gas-like object; `files` swaps the code it runs (what the fake clasp pushed). */
export interface Gas {
  get(params: object): unknown;
  postText(body: string, type: string): unknown;
  run(fn: string): unknown;
  post(body: object): { json: Record<string, unknown> };
  ui: { dialogs: { html: string }[] };
}

/** Starts the fake web app over `gas` (any deployment id) and routes Google's hosts to it until close(). */
export async function fakeWebApp<G extends Gas>(gas: G = backend()) {
  const web = await startFakeWebapp(gas, { deployment: null, echo: "https://script.googleusercontent.com" });
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(input instanceof Request ? input.url : String(input));
    if (u.hostname === "script.google.com" || u.hostname === "script.googleusercontent.com") return real(`${web.base}${u.pathname}${u.search}`, init);
    return real(input, init);
  });
  return {
    gas,
    web: web as { base: string; setState(s: "ok" | "unauthorized" | "login"): void; requests: { method: string; path: string; body: string }[] },
    /** Runs the sheet menu 연결 and returns the code its dialog shows. */
    menuCode: () => {
      gas.run("menuConnect");
      return codeFromDialog(gas) as string;
    },
    close: async () => {
      vi.unstubAllGlobals();
      await web.close();
    },
  };
}

/** A fake clasp in a temp folder, as a ClaspRunner (what runClasp does through npx), and its state. */
export function fakeClasp(fail: string | null = null) {
  const home = mkdtempSync(path.join(tmpdir(), "fake-clasp-"));
  mkdirSync(home, { recursive: true });
  writeState(home, { ...readState(home), fail });
  const calls: string[][] = [];
  const runner: ClaspRunner = async (args, { cwd }) => {
    calls.push(args);
    const out = run(args, { home, cwd }) as { code: number; stdout: string; stderr: string };
    if (out.code !== 0) throw new ClaspError(classify(out.stderr), excerptOf(out.stderr));
    return out.stdout;
  };
  return { home, runner, calls, state: () => readState(home), setFail: (f: string | null) => writeState(home, { ...readState(home), fail: f }) };
}

type ClaspProject = { versions: { files: { name: string; source: string }[] }[]; deployments: { deploymentId: string; versionNumber: number }[] };

/**
 * The fake web app serving what the fake clasp deployed: the project's first deployment and the version it points
 * at, run in one harness (the sheet and properties stay when the deployment moves to another version).
 */
export async function claspWebApp(clasp: { state(): { projects: Record<string, ClaspProject> } }) {
  let gas: Gas & { deploy(files: object[]): void } | null = null;
  let served = "";
  const current = () => {
    const [scriptId, p] = Object.entries(clasp.state().projects)[0] ?? [];
    const d = p?.deployments[0];
    if (!p || !d) throw new Error("fake clasp has deployed nothing yet");
    const files = p.versions[d.versionNumber - 1]!.files.filter((f) => f.name.endsWith(".gs")).map((f) => ({ name: f.name, code: f.source }));
    const key = `${d.deploymentId}@${d.versionNumber}`;
    if (!gas) gas = createGas({ files, scriptId, url: `https://script.google.com/macros/s/${d.deploymentId}/exec` });
    else if (served !== key) gas.deploy(files);
    served = key;
    return gas!;
  };
  const proxy = {
    get: (q: object) => current().get(q),
    postText: (b: string, t: string) => current().postText(b, t),
    post: (b: object) => current().post(b),
    run: (n: string) => current().run(n),
    get ui() {
      return current().ui;
    },
    get stores() {
      return (current() as unknown as { stores: Record<string, Record<string, string>> }).stores;
    },
    get sheets() {
      return (current() as unknown as { sheets: Map<string, FakeTab> }).sheets;
    },
  };
  return fakeWebApp(proxy as Gas & { stores: Record<string, Record<string, string>>; sheets: Map<string, FakeTab> });
}
