// The work folder's own settings (SPEC 4.2, 9.2, 9.3): config.json for values that are not secret (mode, operator,
// the GitHub App's id), and the GitHub App's private key in the OS keychain or, failing that, a 0600 secrets.env.
// Secrets never go through tool arguments or results (SET-2).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { homeDir } from "../config/load.js";
import { UserError, writeAtomic } from "../lib/util.js";

const SettingsSchema = z.looseObject({
  mode: z.enum(["guided", "developer"]).optional(),
  operator: z.string().max(80).optional(),
  github: z.looseObject({ app_id: z.string().regex(/^\d+$/).optional(), slug: z.string().optional(), client_id: z.string().optional() }).optional(),
  /** The participant sign-in OAuth client id (public, SPEC 9.2); events copy it into site.google_client_id. */
  google: z.looseObject({ client_id: z.string().optional() }).optional(),
});
export type Settings = z.infer<typeof SettingsSchema>;
export type Mode = "guided" | "developer";

const settingsFile = () => path.join(homeDir(), "config.json");

export function readSettings(): Settings {
  const file = settingsFile();
  if (!existsSync(file)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new UserError(`config.json in the work folder is not JSON (${(e as Error).message}).`);
  }
  const parsed = SettingsSchema.safeParse(raw);
  if (!parsed.success) throw new UserError(`config.json in the work folder is invalid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return parsed.data;
}

/** readSettings, or {} when config.json is invalid (setup_status reports that). */
export function safeSettings(): Settings {
  try {
    return readSettings();
  } catch {
    return {};
  }
}

export function writeSettings(patch: Partial<Settings>): Settings {
  const next = { ...readSettings(), ...patch };
  const file = settingsFile();
  writeAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** HACKATHON_OPS_MODE wins over config.json; guided is the default (MODE-1). */
export function modeOf(): { mode: Mode; from: "env" | "config.json" | "default" } {
  const env = process.env.HACKATHON_OPS_MODE;
  if (env === "guided" || env === "developer") return { mode: env, from: "env" };
  const mode = safeSettings().mode;
  return mode ? { mode, from: "config.json" } : { mode: "guided", from: "default" };
}

// ---------------------------------------------------------------- secrets (SET-5)

const SERVICE = "simplehackathon";
export const KEY_NAME = "GITHUB_APP_PRIVATE_KEY";
const secretsFile = () => path.join(homeDir(), "secrets.env");
const run = (cmd: string, args: string[], input?: string) => execFileSync(cmd, args, { encoding: "utf8", timeout: 10_000, stdio: ["pipe", "pipe", "ignore"], ...(input !== undefined ? { input } : {}) });

/**
 * The keychain account for a secret: its name and the work folder (hashed: no spaces), so two work folders keep two
 * keys. Names are letters, digits, `_`, `.` and `-` (an operator key's name holds the event and the operator id).
 */
const account = (name: string) => `${name}-${createHash("sha256").update(homeDir()).digest("hex").slice(0, 12)}`;
const checkName = (name: string) => {
  if (!/^[A-Za-z0-9_.-]{1,120}$/.test(name)) throw new Error(`bad secret name ${name}`);
  return name;
};

function keychainGet(name: string): string | null {
  try {
    if (process.platform === "darwin") return run("security", ["find-generic-password", "-s", SERVICE, "-a", account(name), "-w"]).trimEnd() || null;
    if (process.platform === "linux") return run("secret-tool", ["lookup", "service", SERVICE, "account", account(name)]).trimEnd() || null;
  } catch {
    return null;
  }
  return null;
}

function keychainSet(name: string, value: string): boolean {
  if (process.env.HACKATHON_OPS_NO_KEYCHAIN === "1") return false;
  const stored = Buffer.from(value).toString("base64"); // one line, so `security -w` gives it back as written
  try {
    // `security -i` reads the command from stdin, so the secret never shows in the process list.
    if (process.platform === "darwin") run("security", ["-i"], `add-generic-password -U -s ${SERVICE} -a ${account(name)} -w ${stored}\n`);
    else if (process.platform === "linux") run("secret-tool", ["store", "--label", SERVICE, "service", SERVICE, "account", account(name)], stored);
    else return false;
    return keychainGet(name) === stored;
  } catch {
    return false;
  }
}

function fileGet(name: string): string | null {
  if (!existsSync(secretsFile())) return null;
  const line = readFileSync(secretsFile(), "utf8").split("\n").find((l) => l.startsWith(`${name}=`));
  return line ? line.slice(name.length + 1).trim() || null : null;
}

/** Stores a secret: keychain first, else secrets.env with mode 0600. Says where, never what. */
export function storeSecret(name: string, value: string): "keychain" | "secrets.env" {
  if (keychainSet(checkName(name), value)) return "keychain";
  const file = secretsFile();
  const keep = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l && !l.startsWith(`${name}=`)) : [];
  writeAtomic(file, [...keep, `${name}=${Buffer.from(value).toString("base64")}`, ""].join("\n"), 0o600);
  chmodSync(file, 0o600);
  return "secrets.env";
}

/** A stored secret and where it came from: keychain, then secrets.env. */
export function readSecret(name: string): { value: string; from: "keychain" | "secrets.env" } | null {
  const kc = keychainGet(checkName(name));
  if (kc) return { value: Buffer.from(kc, "base64").toString("utf8"), from: "keychain" };
  const f = fileGet(name);
  return f ? { value: Buffer.from(f, "base64").toString("utf8"), from: "secrets.env" } : null;
}

export const storePrivateKey = (pem: string) => storeSecret(KEY_NAME, pem);

/** The App id and private key with where each came from: environment > keychain > secrets.env (SPEC 9.3). */
export function appCredentials(): { appId: string | null; idFrom: string | null; key: string | null; keyFrom: string | null } {
  const fromFile = safeSettings().github?.app_id ?? null;
  const appId = process.env.GITHUB_APP_ID || fromFile;
  const idFrom = process.env.GITHUB_APP_ID ? "env" : fromFile ? "config.json" : null;
  const env = process.env.GITHUB_APP_PRIVATE_KEY;
  if (env) return { appId, idFrom, key: env.replace(/\\n/g, "\n"), keyFrom: "env" };
  if (process.env.GITHUB_APP_PRIVATE_KEY_PATH) {
    const p = process.env.GITHUB_APP_PRIVATE_KEY_PATH;
    return { appId, idFrom, key: existsSync(p) ? readFileSync(p, "utf8") : null, keyFrom: "env (file)" };
  }
  const stored = readSecret(KEY_NAME);
  return stored ? { appId, idFrom, key: stored.value, keyFrom: stored.from } : { appId, idFrom, key: null, keyFrom: null };
}
