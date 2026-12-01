// setup_status, setup_wizard and doctor (SPEC 12.4, 17 items 13–15): what is set up, create an event folder, connect
// the GitHub App, pick the mode, choose where the roster lives, check the org.
import path from "node:path";
import { z } from "zod";
import { exportDev } from "@simple-hackathon/core";
import { homeDir } from "../config/load.js";
import { UserError } from "../lib/util.js";
import { setupStatus } from "../setup/status.js";
import { writeSettings } from "../setup/settings.js";
import { startGithubWizard } from "../setup/wizard.js";
import { currentPage, type LocalPage } from "../setup/page.js";
import { startGoogleWizard } from "../google/wizard.js";
import { googlePreflight } from "../google/preflight.js";
import { eventInit, orgCheck, rosterSources } from "../ops/read.js";
import { setRosterSource } from "../ops/rostersource.js";
import { ctxFor, eventArg, LOCAL_READ, LOCAL_WRITE, operator, READ, type CallCtx, type Registry } from "./common.js";

/**
 * A wizard page, opened through the client when it supports URL-mode elicitation (SPEC 9.4) and given as a link in
 * any case. A call that answers the client's prompt shows the page already open instead of starting a new one.
 */
async function wizardPage(call: CallCtx, key: string, start: () => Promise<LocalPage>, message: string) {
  const page = (call.opener?.answering ? currentPage(key) : null) ?? (await start());
  const opened = call.opener ? await call.opener.open(page.url, message) : "link";
  return { ...page, opened };
}

export function registerSetup(r: Registry) {
  r.op("setup_status", { description: "What is set up and what is missing (mode, GitHub App, events). Start here.", input: {}, annotations: LOCAL_READ }, async () => setupStatus(operator()));

  r.op(
    "github_app",
    {
      description: "Local one-time page that creates or connects the org's GitHub App; the key never enters the chat.",
      input: { org: z.string().regex(/^[A-Za-z0-9-]{1,39}$/) },
      annotations: LOCAL_WRITE,
    },
    async (a, call) => ({
      ...(await wizardPage(call, `github:${a.org}`, () => startGithubWizard(a.org), `${a.org}의 GitHub App을 만들거나 연결하는 이 컴퓨터의 설정 페이지를 엽니다.`)),
      next: "Unless opened is accepted, give the operator this link to open in their browser. When they are done, run setup_status, install the App on the org if they have not, then doctor.",
    }),
  );

  r.op(
    "google_wizard",
    {
      description: "Local one-time page: participant sign-in client id, clasp login, and the sheet's connection code; the operator key never enters the chat.",
      input: { event: eventArg },
      annotations: LOCAL_WRITE,
    },
    async (a, call) => ({
      ...(await wizardPage(call, `google:${a.event}`, () => startGoogleWizard(a.event, operator()), `${a.event} 대회의 Google 연결(로그인 클라이언트 ID, 연결 코드)을 하는 이 컴퓨터의 설정 페이지를 엽니다.`)),
      next: "Unless opened is accepted, give the operator this link. When they are done, run setup_status, then doctor section backend.",
    }),
  );

  r.op(
    "google_preflight",
    {
      description: "Which Google Tier fits this PC and account (Node, npx, clasp login, API toggle, Workspace policy), and the steps only a person can do.",
      input: { event: eventArg.optional() },
      annotations: LOCAL_READ,
    },
    async (a) => googlePreflight(a.event),
  );

  r.op(
    "mode_set",
    {
      description: "guided, or developer (adds JSON Patch and file paths). export_to copies the work folder into a new git-ready folder (MODE-2).",
      input: { mode: z.enum(["guided", "developer"]), export_to: z.string().min(1).optional().describe("Absolute path of a new or empty folder, developer only.") },
      annotations: LOCAL_WRITE,
    },
    async (a) => {
      if (a.export_to && a.mode !== "developer") throw new UserError("export_to only goes with mode developer.");
      if (a.export_to && !path.isAbsolute(a.export_to)) throw new UserError("export_to must be an absolute path.");
      writeSettings({ mode: a.mode });
      const note = process.env.HACKATHON_OPS_MODE ? { note: `HACKATHON_OPS_MODE=${process.env.HACKATHON_OPS_MODE} is set and wins over config.json.` } : {};
      if (!a.export_to) return { mode: a.mode, ...note };
      let out;
      try {
        out = exportDev(homeDir(), a.export_to);
      } catch (e) {
        throw new UserError(`The work folder was not exported: ${(e as Error).message}`);
      }
      return {
        mode: a.mode,
        exported_to: a.export_to,
        tracked: out.tracked,
        ignored_by_git: out.ignored.length,
        not_copied: out.skipped,
        next: `Set HACKATHON_OPS_HOME to ${a.export_to} in the MCP client config and restart the server; that folder is the source from then on. Its .gitignore keeps binding.json, secrets, applied/, state.db and participant files out of git. The old folder stays as it was.`,
        ...note,
      };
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
