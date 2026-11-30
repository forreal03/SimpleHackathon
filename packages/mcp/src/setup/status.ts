// setup_status (SPEC 12.4, 17 item 14): what is set up and what is missing, without values and without the network.
import { createPrivateKey } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { EVENT_ID_RE, homeDir } from "../config/load.js";
import { loadV2Event } from "../event/source.js";
import { errorMessage } from "../github/api.js";
import { appCredentials, modeOf, readSettings } from "./settings.js";

function pemOk(pem: string): boolean {
  try {
    return !!createPrivateKey(pem);
  } catch {
    return false;
  }
}

export function setupStatus() {
  const home = homeDir();
  const next: string[] = [];
  let settings: { file: "present" | "absent" | "invalid"; error?: string; operator?: boolean } = { file: existsSync(path.join(home, "config.json")) ? "present" : "absent" };
  try {
    const s = readSettings();
    settings = { ...settings, operator: !!(process.env.HACKATHON_OPS_OPERATOR || s.operator) };
  } catch (e) {
    settings = { file: "invalid", error: errorMessage(e) };
    next.push("Fix config.json in the work folder (it must be JSON with mode, operator, github).");
  }
  const mode = modeOf();

  const cred = appCredentials();
  const keyValid = cred.key === null ? null : pemOk(cred.key);
  const token = process.env.GITHUB_TOKEN ? "GITHUB_TOKEN" : process.env.HACKATHON_OPS_GITHUB_FROM_GH === "1" ? "gh auth token" : null;
  const app = !!cred.appId && keyValid === true;
  const warnings: string[] = [];
  if (!app && token && mode.mode === "guided") warnings.push(`${token} gives the server everything your own GitHub account can do. Use a GitHub App (setup_wizard action github) unless you are in developer mode (SET-9).`);
  if (cred.key && keyValid === false) next.push(`The GitHub App private key from ${cred.keyFrom} is not a PEM private key. Run setup_wizard action github and connect the App again.`);
  if (!app && !token) next.push("Create or connect the GitHub App: setup_wizard action github (needs the org name). Then install it on the org and run doctor.");
  else if (!cred.appId && cred.key) next.push("The private key is there but the App ID is not: run setup_wizard action github and connect the existing App.");

  const eventsDir = path.join(home, "events");
  const events = existsSync(eventsDir)
    ? readdirSync(eventsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && EVENT_ID_RE.test(d.name) && existsSync(path.join(eventsDir, d.name, "event.yaml")))
        .map((d) => {
          try {
            const ev = loadV2Event(d.name);
            const count = (s: string) => ev.diagnostics.filter((x) => x.severity === s).length;
            return { id: d.name, format: ev.format, errors: count("error"), warnings: count("warning"), github_ops: ev.config?.addons.github_ops?.enabled === true };
          } catch (e) {
            return { id: d.name, error: errorMessage(e) };
          }
        })
    : [];
  if (events.length === 0) next.push("Create an event: setup_wizard (action init) with event_id and org.");
  for (const e of events) if ("errors" in e && e.errors && e.errors > 0) next.push(`Fix the ${e.errors} error(s) in events/${e.id}/event.yaml (event_get lists them).`);

  const google = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  return {
    ready: app || !!token,
    home,
    mode: { ...mode, note: mode.mode === "guided" ? "Plans show plain summaries; developer mode adds the JSON Patch and file locations." : "Plans include the JSON Patch, edited paths and values, and file locations." },
    settings,
    github: {
      app_id: cred.appId ? { from: cred.idFrom } : null,
      private_key: cred.keyFrom ? { from: cred.keyFrom, valid: keyValid } : null,
      token,
      auth: app ? "app" : token ? "token" : null,
    },
    google_roster_credentials: google ? { from: "GOOGLE_APPLICATION_CREDENTIALS", file_exists: existsSync(google) } : null,
    events,
    warnings,
    next: next.length ? next : ["Everything this version checks is set. Run doctor to check the org and the App installation online."],
    note: "Values are never shown. The GitHub org and App installation are checked online by doctor.",
  };
}
