// setup_status, setup_wizard and doctor (SPEC 12.4, 17 items 13–15): what is set up, create an event folder, connect
// the GitHub App, pick the mode, choose where the roster lives, check the org.
import { z } from "zod";
import { setupStatus } from "../setup/status.js";
import { writeSettings } from "../setup/settings.js";
import { startGithubWizard } from "../setup/wizard.js";
import { eventInit, orgCheck, rosterSources } from "../ops/read.js";
import { setRosterSource } from "../ops/rostersource.js";
import { ctxFor, eventArg, LOCAL_READ, LOCAL_WRITE, READ, type Registry } from "./common.js";

export function registerSetup(r: Registry) {
  r.op("setup_status", { description: "What is set up and what is missing (mode, GitHub App, events). Start here.", input: {}, annotations: LOCAL_READ }, async () => setupStatus());

  r.op(
    "github_app",
    {
      description: "Local one-time page that creates or connects the org's GitHub App; the key never enters the chat.",
      input: { org: z.string().regex(/^[A-Za-z0-9-]{1,39}$/) },
      annotations: LOCAL_WRITE,
    },
    async (a) => ({
      ...(await startGithubWizard(a.org)),
      next: "Give the operator this link to open in their browser. When they are done, run setup_status, install the App on the org if they have not, then doctor.",
    }),
  );

  r.op(
    "mode_set",
    { description: "guided, or developer (adds JSON Patch and file paths).", input: { mode: z.enum(["guided", "developer"]) }, annotations: LOCAL_WRITE },
    async (a) => {
      writeSettings({ mode: a.mode });
      return { mode: a.mode, ...(process.env.HACKATHON_OPS_MODE ? { note: `HACKATHON_OPS_MODE=${process.env.HACKATHON_OPS_MODE} is set and wins over config.json.` } : {}) };
    },
  );

  r.op(
    "event_init",
    {
      description: "Creates events/<event_id>/event.yaml from the example.",
      input: {
        event_id: eventArg,
        org: z.string().min(1).describe("The event's GitHub org."),
        roster_source: z.enum(["local", "google_sheets"]).optional(),
        spreadsheet: z.string().optional().describe("Sheet link, for google_sheets."),
        overwrite: z.boolean().optional(),
      },
      annotations: LOCAL_WRITE,
    },
    async (a) => eventInit(a),
  );

  r.op(
    "roster_source_set",
    {
      description: "Roster in local CSV files or a Google Sheet.",
      input: { event: eventArg, source: z.enum(["local", "google_sheets"]), spreadsheet: z.string().optional().describe("Sheet link, for google_sheets.") },
      annotations: LOCAL_WRITE,
    },
    async (a) => {
      const out = setRosterSource(a.event, a.source, a.spreadsheet);
      const ctx = await ctxFor(a.event, false);
      ctx.db.audit({ actor: ctx.actor, tool: "roster_source_set", plan_id: null, target: "roster", result: "ok", detail: { source: a.source } });
      return out;
    },
  );

  r.read("org_check", "Org settings, 2FA, App permissions, roster access, templates.", READ, orgCheck);
  r.read("roster_sources", "Roster tabs and columns, gaps, whom to share with.", READ, rosterSources, false);
}
