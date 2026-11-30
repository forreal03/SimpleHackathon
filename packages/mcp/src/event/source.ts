// The event's v2 config (SPEC 6) as core reads it: <home>/events/<id>/event.yaml with its extends chain
// (profiles under <home>/profiles, presets bundled). The GitHub tools read the same file through
// config/load.ts, in either format; a 0.1.0 file gets a V010_FORMAT diagnostic here and event_get shows it converted.
import { existsSync } from "node:fs";
import path from "node:path";
import { checkFile, type Diagnostic, type ResolvedConfig, type SourceFile } from "@simple-hackathon/core";
import { eventDir, homeDir } from "../config/load.js";
import { UserError } from "../lib/util.js";

/** Most diagnostics a result lists (SPEC 12.3 caps result size); the counts always cover all of them. */
export const MAX_DIAGNOSTICS = 200;

export interface V2Event {
  id: string;
  dir: string;
  file: string;
  /** "0.1.0" when the file is the MCP 0.1.0 format, which core does not read. */
  format: "v2" | "0.1.0";
  /** The merged config, or null when loading failed. Present with errors too: check found them after merging. */
  config: ResolvedConfig | null;
  files: SourceFile[];
  diagnostics: Diagnostic[];
  errors: number;
}

/** Loads and checks the event's v2 config. Throws only when there is no file; every problem in it is a diagnostic. */
export function loadV2Event(eventId: string): V2Event {
  const dir = eventDir(eventId);
  const file = path.join(dir, "event.yaml");
  if (!existsSync(file)) throw new UserError(`No config for event "${eventId}" (looked for events/${eventId}/event.yaml).`);
  const checked = checkFile(file, { home: homeDir() });
  const diagnostics = [...checked.diagnostics];
  const format = diagnostics.some((d) => d.code === "V010_FORMAT") ? "0.1.0" : "v2";
  const id = checked.config?.event.id;
  if (checked.config && checked.config.kind === "event" && id !== undefined && id !== eventId) {
    diagnostics.unshift({
      id: "SCHEMA",
      code: "EVENT_ID_FOLDER",
      severity: "error",
      path: "event.id",
      message: `event.id는 "${id}"인데 폴더 이름은 "${eventId}"입니다. 둘을 같게 적어 주세요.`,
    });
  }
  if (checked.config && checked.config.kind !== "event") {
    diagnostics.unshift({ id: "SCHEMA", code: "NOT_EVENT", severity: "error", path: "kind", message: `events/${eventId}/event.yaml은 kind: event여야 합니다.` });
  }
  return { id: eventId, dir, file, format, config: checked.config, files: checked.files, diagnostics, errors: diagnostics.filter((d) => d.severity === "error").length };
}

/** Counts by severity and the first MAX_DIAGNOSTICS diagnostics, errors first. Paths of files are shown from <home>. */
export function checkSummary(diagnostics: readonly Diagnostic[]) {
  const count = (s: Diagnostic["severity"]) => diagnostics.filter((d) => d.severity === s).length;
  const order = { error: 0, warning: 1, info: 2 } as const;
  const sorted = diagnostics
    .map((d, i) => ({ d, i }))
    .sort((a, b) => order[a.d.severity] - order[b.d.severity] || a.i - b.i)
    .map(({ d }) => ({ ...d, path: relativeToHome(d.path) }));
  return {
    errors: count("error"),
    warnings: count("warning"),
    infos: count("info"),
    diagnostics: sorted.slice(0, MAX_DIAGNOSTICS),
    ...(sorted.length > MAX_DIAGNOSTICS ? { diagnostics_omitted: sorted.length - MAX_DIAGNOSTICS } : {}),
  };
}

/** core names files relative to the process's cwd; results name them from <home> instead. */
function relativeToHome(p: string): string {
  if (!path.isAbsolute(p)) return p;
  const rel = path.relative(homeDir(), p);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : path.basename(p);
}

/** The error a plan gives when the config has check errors: the first 20, each with rule, path and message. */
export function configErrors(diagnostics: readonly Diagnostic[], what: string, hint = ""): UserError {
  const errors = diagnostics.filter((d) => d.severity === "error");
  const shown = errors.slice(0, 20).map((d) => `  - [${d.id}${d.code ? ` ${d.code}` : ""}] ${relativeToHome(d.path)}: ${d.message}`);
  if (errors.length > 20) shown.push(`  - ... ${errors.length - 20} more`);
  return new UserError(`${what} has ${errors.length} error(s), so no plan was made.${hint}\n${shown.join("\n")}`);
}
