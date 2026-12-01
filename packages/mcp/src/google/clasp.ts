// clasp, Google's Apps Script command line, run only when it is needed (SPEC 8.2 Tier 1, PROV-2): `npx -y
// @google/clasp@<pinned>`, never a dependency of the package. Its failures are told apart by their text (PROV-1, 8.6);
// the texts are what clasp 3.4.1 is expected to print and M3 step B checks them against the real clasp ("B:").
import { execFile } from "node:child_process";
import { UserError } from "../lib/util.js";

export const CLASP_VERSION = "3.4.1";
const PKG = `@google/clasp@${CLASP_VERSION}`;

export type ClaspFailure = "no_npx" | "not_downloaded" | "not_logged_in" | "api_disabled" | "policy" | "version_limit" | "timeout" | "unknown";

/** B: the words each situation's message holds. The first match wins; anything else is "unknown". */
const PATTERNS: [ClaspFailure, RegExp][] = [
  ["not_downloaded", /npx canceled due to missing packages|missing packages and no YES option/i],
  ["not_logged_in", /no credentials found|not logged in|clasp login|invalid_grant/i],
  ["api_disabled", /Apps Script API|script\.google\.com\/home\/usersettings/i],
  ["policy", /access blocked|admin_policy_enforced|organization'?s policy|org_internal|has not been granted access/i],
  ["version_limit", /version limit|200 versions/i],
];

export function classify(text: string): ClaspFailure {
  return PATTERNS.find(([, re]) => re.test(text))?.[0] ?? "unknown";
}

export class ClaspError extends UserError {
  constructor(
    readonly kind: ClaspFailure,
    readonly excerpt: string,
  ) {
    super(`clasp failed (${kind}): ${excerpt}`);
    this.name = "ClaspError";
  }
}

/** One line of clasp output, without anything that looks like an email or a token, for results and errors. */
export const excerptOf = (text: string) =>
  text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "***@***")
    .replace(/\b(ya29|1\/\/)[\w.-]+/g, "***")
    .trim()
    .split("\n")
    .filter(Boolean)
    .slice(-3)
    .join(" / ")
    .slice(0, 300);

export type ClaspRunner = (args: string[], opts: { cwd: string; download: boolean; timeoutMs: number }) => Promise<string>;

const WINDOWS = process.platform === "win32";
/** npx on Windows is a .cmd file, which Node only starts through a shell; the kit's arguments never need quoting. */
const SAFE_ARG = /^[\w@./:=-]+$/;

/** Runs clasp through npx. `download: false` makes npx fail instead of fetching clasp (about 263 MB the first time). */
export const runClasp: ClaspRunner = (args, { cwd, download, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const argv = [download ? "-y" : "--no", PKG, ...args];
    const bad = argv.find((a) => !SAFE_ARG.test(a));
    if (bad) return reject(new Error(`unsafe clasp argument ${JSON.stringify(bad)}`));
    execFile(WINDOWS ? "npx.cmd" : "npx", argv, { cwd, timeout: timeoutMs, shell: WINDOWS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(String(stdout));
      const e = err as NodeJS.ErrnoException & { killed?: boolean };
      if (e.code === "ENOENT") return reject(new ClaspError("no_npx", "npx was not found on PATH"));
      if (e.killed) return reject(new ClaspError("timeout", `clasp ${args[0]} took longer than ${Math.round(timeoutMs / 1000)} s`));
      const text = `${String(stderr)}\n${String(stdout)}`;
      reject(new ClaspError(classify(text), excerptOf(text) || e.message));
    });
  });
