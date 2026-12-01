// What the backend tests share: the built backend in the harness, the example _config tab, the menu's connection
// code and signed operator requests (what the MCP sends in M3 step H).
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { buildBackend, SCRIPT_FILES } from "../scripts/build.mjs";
import { createGas } from "./harness/index.mjs";

export const BUILT = await buildBackend({ write: false });
export const TAB = JSON.parse(readFileSync(new URL("./fixtures/company.config-tab.json", import.meta.url), "utf8"));

/** The built backend (Core.gs, Rules.gs, Build.gs) in a fresh harness. */
export function backend(options = {}) {
  return createGas({ files: SCRIPT_FILES.map((name) => ({ name, code: BUILT[name] })), ...options });
}

/** The example tab at another revision, with `edit` applied to a copy of its config. */
export function tabAt(revision, edit = () => {}) {
  const tab = structuredClone(TAB);
  tab.revision = revision;
  tab.config_hash = String(revision).padStart(16, "0");
  edit(tab.config);
  return tab;
}

/** The code the menu dialog shows, without its dashes. */
export function codeFromDialog(gas) {
  const html = gas.ui.dialogs.at(-1).html;
  return /([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})/.exec(html).slice(1).join("");
}

/** Runs the menu's 연결 (setup and a code) and exchanges the code: { operator, key }. */
export function connectOwner(gas) {
  gas.run("menuConnect");
  const res = gas.post({ action: "connect", code: codeFromDialog(gas) }).json;
  if (!res.ok) throw new Error(`connect failed: ${JSON.stringify(res)}`);
  return res;
}

/** A signed operator request. `over` replaces fields after signing (to test refusals). */
export function signed(op, body, over = {}) {
  const r = { action: "op", operator: op.operator, ts: over.ts ?? Date.now(), nonce: over.nonce ?? randomBytes(12).toString("base64url"), body: JSON.stringify(body) };
  r.sig = createHmac("sha256", over.key ?? op.key).update([r.operator, r.ts, r.nonce, r.body].join("\n")).digest("base64url");
  return { ...r, ...over.fields };
}
