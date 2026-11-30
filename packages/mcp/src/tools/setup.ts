// setup_wizard and doctor (SPEC 12.4): create an event folder, choose where the roster lives, check the org.
import { z } from "zod";
import { eventInit, orgCheck, rosterSources } from "../ops/read.js";
import { setRosterSource } from "../ops/rostersource.js";
import { ctxFor, eventArg, LOCAL_WRITE, READ, type Registry } from "./common.js";

export function registerSetup(r: Registry) {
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
