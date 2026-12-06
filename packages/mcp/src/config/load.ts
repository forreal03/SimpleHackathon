import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { addonEnabled, findAddon, loadConfig, type ResolvedConfig } from "@simple-hackathon/core";
import { AppPolicySchema, EventConfigSchema, type AppPolicy, type EventConfig } from "./schema.js";
import { UserError } from "../lib/util.js";

/** The event sheet's tabs as the roster tables (google/roster.ts turns the sheet into them). */
export const SHEET_ROSTER = {
  source: "backend",
  participants_tab: "participants",
  assignment_tab: "teams",
  columns: { email: "email", name: "name", github_login: "github_login" },
  assignment_columns: { team_no: "team", email: "email", role: "role", track: "track" },
};

export const EVENT_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

/** Folder that holds `events/` and `policies/`. Set HACKATHON_OPS_HOME when the client starts the server elsewhere. */
export function homeDir(): string {
  return path.resolve(process.env.HACKATHON_OPS_HOME ?? process.cwd());
}

/** Event folders under <home>/events that hold an event.yaml, in directory order. */
export function eventIds(): string[] {
  const dir = path.join(homeDir(), "events");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && EVENT_ID_RE.test(d.name) && existsSync(path.join(dir, d.name, "event.yaml")))
    .map((d) => d.name);
}

export function eventDir(eventId: string): string {
  if (!EVENT_ID_RE.test(eventId)) throw new UserError(`Invalid event id "${eventId}".`);
  const dir = path.resolve(homeDir(), "events", eventId);
  // Defence in depth: the regex already rules out "..", but never leave events/.
  if (!dir.startsWith(path.resolve(homeDir(), "events") + path.sep)) throw new UserError("Invalid event path.");
  return dir;
}

export interface LoadedEvent {
  id: string;
  dir: string;
  cfg: EventConfig;
  policy: AppPolicy;
}

function formatZodError(file: string, issues: { path: PropertyKey[]; message: string }[]): string {
  return `${file} is invalid:\n` + issues.map((i) => `  - ${i.path.map(String).join(".") || "(root)"}: ${i.message}`).join("\n");
}

/**
 * Accepts https://docs.google.com/spreadsheets/d/<id>/edit..., https://drive.google.com/file/d/<id>/view,
 * https://drive.google.com/open?id=<id>, or the bare ID.
 */
export function spreadsheetIdFrom(value: string): string | null {
  const v = value.trim();
  const m = v.match(/\/(?:spreadsheets\/d|file\/d)\/([A-Za-z0-9_-]{20,})/) ?? v.match(/[?&]id=([A-Za-z0-9_-]{20,})/);
  if (m?.[1]) return m[1];
  return /^[A-Za-z0-9_-]{20,}$/.test(v) ? v : null;
}

/** Whether the text is a v2 config (it has `schema`); 0.1.0 files have `event_id` at the top instead. */
function isV2Text(text: string): boolean {
  const data: unknown = YAML.parse(text);
  return typeof data === "object" && data !== null && !Array.isArray(data) && Object.hasOwn(data, "schema");
}

/**
 * The GitHub tools' view of a v2 config (MCP config unification, SPEC 17 M2 #10): the 0.1.0 shape they
 * were written for, read from the v2 places migrateV010 moves things to (design doc 11.6). Track keys are
 * the v2 track ids; the track name is an alias so the roster's track column still matches it.
 * Deadlines are always on in v2 (going public waits for them, SPEC 15.1), so freeze_enabled stays true;
 * addons.integrity_check.prep is the preparation period and its late_push switches the late-push flags.
 */
function fromV2(config: ResolvedConfig, file: string): unknown {
  if (!addonEnabled(config, "github_ops")) throw new UserError(`${file}: the GitHub tools need addons.github_ops: { enabled: true } and a github section.`);
  const options = (id: string): Record<string, unknown> => {
    const { enabled: _on, ...rest } = (Object.hasOwn(config.addons, id) ? config.addons[id] : {}) as Record<string, unknown>;
    return findAddon(id)!.options.parse(rest) as Record<string, unknown>;
  };
  const ops = options("github_ops") as { write_delay_ms: number; templates: Record<string, string> };
  // Without the integrity_check add-on there are no commit-history checks, so no late-push flags either.
  const integrity = (addonEnabled(config, "integrity_check") ? options("integrity_check") : { prep: null, late_push: { enabled: false, tracks: {} } }) as {
    prep: { from: string | null } | null;
    late_push: { enabled: boolean; tracks: Record<string, boolean> };
  };
  const sizes = Object.values(config.tracks).flatMap((t) => (t.team_size ? [t.team_size] : []));
  return {
    event_id: config.event.id,
    timezone: config.event.timezone,
    write_delay_ms: ops.write_delay_ms,
    github: config.github,
    roster: config.roster,
    ...(sizes.length > 0 ? { teams: { size: [Math.min(...sizes.map((s) => s.min)), Math.max(...sizes.map((s) => s.max))] } } : {}),
    tracks: Object.fromEntries(
      Object.entries(config.tracks).map(([id, t]) => [
        id,
        {
          id: t.id ?? id,
          aliases: [...(t.name !== id ? [t.name] : []), ...t.aliases.filter((a) => a !== t.name)],
          teams: t.teams,
          ...(Object.hasOwn(ops.templates, id) ? { template: ops.templates[id] } : {}),
          ...(t.submit_deadline ? { freeze_at: t.submit_deadline } : {}),
          ...(Object.hasOwn(integrity.late_push.tracks, id) ? { late_push: integrity.late_push.tracks[id] } : {}),
        },
      ]),
    ),
    ...(config.repo !== undefined ? { repo: config.repo } : {}),
    ...(config.reviewers !== undefined ? { reviewers: config.reviewers } : {}),
    schedule: {
      ...(config.schedule.main?.start ? { start_at: config.schedule.main.start } : {}),
      ...(config.schedule.main?.submit_deadline ? { freeze_at: config.schedule.main.submit_deadline } : {}),
      prep_enabled: integrity.prep !== null,
      ...(integrity.prep?.from ? { prep_from: integrity.prep.from } : {}),
      freeze_enabled: true,
      late_push: integrity.late_push.enabled,
    },
    ...(config.app_policy !== undefined ? { app_policy: config.app_policy } : {}),
  };
}

/** Loads a v2 event.yaml (with its extends chain) from `file`, using `text` for the file itself. */
function v2Data(text: string, file: string): unknown {
  const loaded = loadConfig(file, { home: homeDir(), entryText: text });
  if (!loaded.config) {
    const errors = loaded.diagnostics.filter((d) => d.severity === "error");
    throw new UserError(`${file} is invalid:\n` + errors.map((d) => `  - [${d.id}] ${d.path}: ${d.message}`).join("\n"));
  }
  // An event bound to a backend reads its roster from the event sheet and ignores a roster section (SPEC 17, M3 K). So
  // does an event without one (new in 0.4.0): before event_init_plan makes the sheet, only the calls that read the
  // roster stop, pointing at event_init_plan (google/roster.ts, SET-1); the schedule and the org checks still work.
  const binding = path.join(path.dirname(file), "binding.json");
  const bound = path.isAbsolute(file) && existsSync(binding) && !!(JSON.parse(readFileSync(binding, "utf8")) as { web_app_url?: string }).web_app_url;
  // fromV2 comes first in both paths: an event without github_ops gets that refusal, not roster advice.
  if (bound || !loaded.config.roster) return { ...(fromV2(loaded.config, file) as object), roster: SHEET_ROSTER };
  return fromV2(loaded.config, file);
}

export function parseEventYaml(text: string, file = "event.yaml"): EventConfig {
  const parsed = EventConfigSchema.safeParse(isV2Text(text) ? v2Data(text, file) : YAML.parse(text));
  if (!parsed.success) throw new UserError(formatZodError(file, parsed.error.issues));
  const cfg = parsed.data;
  if (cfg.roster.source === "google_sheets") {
    const raw = cfg.roster.spreadsheet ?? cfg.roster.spreadsheet_id;
    if (!raw) throw new UserError(`${file}: roster.spreadsheet (the sheet's link) is required when roster.source is google_sheets.`);
    const id = spreadsheetIdFrom(raw);
    if (!id) throw new UserError(`${file}: roster.spreadsheet "${raw}" is not a Google Sheets link or ID.`);
    cfg.roster.spreadsheet_id = id;
  }
  if (cfg.teams.size[0] > cfg.teams.size[1]) throw new UserError(`${file}: teams.size must be [min, max].`);
  return cfg;
}

function parsePolicyYaml(text: string, file = "app-policy.yaml"): AppPolicy {
  const parsed = AppPolicySchema.safeParse(YAML.parse(text) ?? {});
  if (!parsed.success) throw new UserError(formatZodError(file, parsed.error.issues));
  return parsed.data;
}

export function loadEvent(eventId: string): LoadedEvent {
  const dir = eventDir(eventId);
  const file = path.join(dir, "event.yaml");
  if (!existsSync(file)) {
    throw new UserError(`No config for event "${eventId}" (looked for ${file}). Run setup_wizard first.`);
  }
  const cfg = parseEventYaml(readFileSync(file, "utf8"), file);
  if (cfg.event_id !== eventId) {
    throw new UserError(`${file}: event_id is "${cfg.event_id}" but the folder is "${eventId}".`);
  }
  const policyFile = path.resolve(dir, cfg.app_policy);
  const policy = existsSync(policyFile)
    ? parsePolicyYaml(readFileSync(policyFile, "utf8"), policyFile)
    : AppPolicySchema.parse({});
  return { id: eventId, dir, cfg, policy };
}
