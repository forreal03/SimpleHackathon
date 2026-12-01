// End-to-end harness: the built bundle (dist/index.js) started over stdio and driven by the MCP SDK client, the way an
// MCP client app runs it. Each server gets its own temp HACKATHON_OPS_HOME, no GitHub credentials, no keychain writes,
// and the preload (preload.mjs) that keeps it off the network and lets a test move its clock.
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

export const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const REPO = path.resolve(PKG, "..", "..");
export const DIST = path.join(PKG, "dist", "index.js");
export const PRELOAD = pathToFileURL(path.join(PKG, "test", "e2e", "preload.mjs")).href;

if (!existsSync(DIST)) throw new Error(`${DIST} is missing: run npm run build first (npm run smoke:e2e builds nothing).`);

/** Environment variables that could hand the server real credentials or settings. All are cleared. */
const CLEARED = [
  "GITHUB_TOKEN", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_PRIVATE_KEY_PATH", "HACKATHON_OPS_GITHUB_FROM_GH",
  "HACKATHON_OPS_MODE", "HACKATHON_OPS_OPERATOR", "GOOGLE_APPLICATION_CREDENTIALS", "NODE_OPTIONS",
];

export type Answer = "accept" | "decline" | "cancel" | "accept-unchecked";

export interface ServerOptions {
  /** HACKATHON_OPS_HOME; a new temp folder when omitted. */
  home?: string;
  env?: Record<string, string>;
  /** 2025: initialize and server-to-client elicitation. 2026: the 2026-07-28 protocol with input_required. */
  era?: "2025" | "2026";
  /** How the client answers the approval prompt; null = a client without elicitation. */
  elicitation?: Answer | (() => Answer) | null;
  /** A client with URL-mode elicitation (SPEC 9.4) that answers this way; omitted = no URL mode. */
  urlElicitation?: "accept" | "decline";
  /** 2026 only: the client does not answer input_required itself (callRaw shows it). */
  manualInput?: boolean;
  /** Start something else than `node dist/index.js` (the installed package), without the preload. */
  command?: { command: string; args: string[]; cwd: string };
}

export interface Called {
  isError: boolean;
  text: string;
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export async function startServer(opts: ServerOptions = {}) {
  const home = opts.home ?? mkdtempSync(path.join(tmpdir(), "hackathon-ops-e2e-"));
  const base = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !CLEARED.includes(k))) as Record<string, string>;
  const env = { ...base, HACKATHON_OPS_HOME: home, HACKATHON_OPS_NO_KEYCHAIN: "1", HACKATHON_OPS_OPERATOR: "e2e-operator", ...opts.env };
  const command = opts.command ?? { command: process.execPath, args: ["--import", PRELOAD, DIST], cwd: home };
  const transport = new StdioClientTransport({ ...command, env, stderr: "pipe" });
  let stderr = "";
  transport.stderr?.on("data", (chunk) => (stderr += chunk));

  const prompts: { message: string; requestedSchema: unknown }[] = [];
  const opened: { message: string; url: string }[] = [];
  const elicitation = { ...(opts.elicitation ? { form: {} } : {}), ...(opts.urlElicitation ? { url: {} } : {}) };
  const client = new Client(
    { name: "e2e", version: "0.0.0" },
    {
      capabilities: Object.keys(elicitation).length ? { elicitation } : {},
      ...(opts.era === "2026" ? { versionNegotiation: { mode: { pin: "2026-07-28" as const } } } : {}),
      ...(opts.manualInput ? { inputRequired: { autoFulfill: false } } : {}),
    },
  );
  if (opts.elicitation || opts.urlElicitation) {
    const pick = opts.elicitation ?? "cancel";
    client.setRequestHandler("elicitation/create", async (req) => {
      const params = req.params as { mode?: string; message: string; requestedSchema: unknown; url?: string };
      if (params.mode === "url") {
        opened.push({ message: params.message, url: params.url! });
        return { action: opts.urlElicitation ?? "cancel" };
      }
      prompts.push({ message: params.message, requestedSchema: params.requestedSchema });
      const answer = typeof pick === "function" ? pick() : pick;
      if (answer === "accept") return { action: "accept", content: { approve: true } };
      if (answer === "accept-unchecked") return { action: "accept", content: { approve: false } };
      return { action: answer };
    });
  }
  try {
    await client.connect(transport);
  } catch (err) {
    throw new Error(`server did not start: ${(err as Error).message}\n${stderr}`);
  }

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Called> => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { type: string; text: string }[])[0]?.text ?? "";
    let json = null;
    if (!res.isError) json = JSON.parse(text);
    return { isError: !!res.isError, text, json };
  };
  const close = async (keepHome = false) => {
    await client.close();
    if (!keepHome && !opts.home) rmSync(home, { recursive: true, force: true });
  };
  return { client, call, home, prompts, opened, stderr: () => stderr, close };
}

/** A temp work folder holding the reference example (profile example-univ, event example-2027). */
export function exampleHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), "hackathon-ops-e2e-"));
  cpSync(path.join(REPO, "examples", "reference-2track"), home, { recursive: true });
  return home;
}

/** A file the preload reads as the clock offset in milliseconds. */
export function clock() {
  const dir = mkdtempSync(path.join(tmpdir(), "hackathon-ops-clock-"));
  const file = path.join(dir, "offset");
  writeFileSync(file, "0");
  return {
    env: { E2E_CLOCK_FILE: file },
    /** Moves the server's clock to `ms` after the real time and waits for the preload to see it. */
    async set(ms: number) {
      writeFileSync(file, String(ms));
      await new Promise((r) => setTimeout(r, 120));
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
