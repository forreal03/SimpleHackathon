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
  r.op("setup_status", { description: "What is set up and what is missing (mode, GitHub App, events), without values or network.", input: {}, annotations: LOCAL_READ }, async () => setupStatus());

  r.op(
    "github_app",
    {
      description: "Opens a local page (one-time link, 15 minutes) that creates the org's GitHub App or connects an existing one. The key never passes through the chat.",
      input: { org: z.string().regex(/^[A-Za-z0-9-]{1,39}$/).describe("GitHub organization for the event.") },
      annotations: LOCAL_WRITE,
    },
    async (a) => ({
      ...(await startGithubWizard(a.org)),
      next: "Give the operator this link to open in their browser. When they are done, run setup_status, install the App on the org if they have not, then doctor.",
    }),
  );

  r.op(
    "mode_set",
    { description: "Sets guided (plain plan summaries) or developer mode (adds JSON Patch and file locations) in config.json.", input: { mode: z.enum(["guided", "developer"]) }, annotations: LOCAL_WRITE },
    async (a) => {
      writeSettings({ mode: a.mode });
      return { mode: a.mode, ...(process.env.HACKATHON_OPS_MODE ? { note: `HACKATHON_OPS_MODE=${process.env.HACKATHON_OPS_MODE} is set and wins over config.json.` } : {}) };
    },
  );

  r.op(
    "event_init",
    {
      description: "Creates events/<event_id>/event.yaml from the example, or checks the existing one.",
      input: {
        event_id: eventArg,
        org: z.string().min(1).describe("GitHub organization created for this event."),
        roster_source: z.enum(["local", "google_sheets"]).optional().describe("Participant list: CSV files on this computer, or a Google Sheet (read-only)."),
        spreadsheet: z.string().optional().describe("Google Sheet link, for google_sheets."),
        overwrite: z.boolean().optional().describe("Replace an existing event.yaml with the example."),
      },
      annotations: LOCAL_WRITE,
    },
    async (a) => eventInit(a),
  );

  r.op(
    "roster_source_set",
    {
      description: "Roster in local CSV files or a Google Sheet.",
      input: { event: eventArg, source: z.enum(["local", "google_sheets"]), spreadsheet: z.string().optional().describe("Google Sheet link, for google_sheets.") },
      annotations: LOCAL_WRITE,
    },
    async (a) => {
      const out = setRosterSource(a.event, a.source, a.spreadsheet);
      const ctx = await ctxFor(a.event, false);
      ctx.db.audit({ actor: ctx.actor, tool: "roster_source_set", plan_id: null, target: "roster", result: "ok", detail: { source: a.source } });
      return out;
    },
  );

  r.op(
    "org_check",
    {
      description: "Org permissions, 2FA, GitHub App permissions, roster access, templates.",
      input: { event: eventArg },
      annotations: READ,
    },
    async (a) => orgCheck(await ctxFor(a.event)),
  );

  r.op(
    "roster_sources",
    {
      description: "Roster sheet tabs, columns, gaps, and whom to share it with.",
      input: { event: eventArg },
      annotations: READ,
    },
    async (a) => rosterSources(await ctxFor(a.event, false)),
  );
}
