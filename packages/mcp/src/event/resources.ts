// Read-only resources of SPEC 12.1: the config JSON Schema, the formula reference and each event's
// current config. They read local files only and never call GitHub.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { configJsonSchema, formulaReference } from "@simple-hackathon/core";
import { EVENT_ID_RE, homeDir } from "../config/load.js";
import { readApplied } from "./plan.js";
import { checkSummary, loadV2Event } from "./source.js";

const json = (uri: URL, value: unknown) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(value, null, 2) }] });

/** Event folders under <home>/events that hold an event.yaml, sorted. */
function eventIds(): string[] {
  const dir = path.join(homeDir(), "events");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && EVENT_ID_RE.test(d.name) && existsSync(path.join(dir, d.name, "event.yaml")))
    .map((d) => d.name)
    .sort();
}

/**
 * The current config of one event: the applied revision (applied/_config.json) when there is one,
 * otherwise the resolved config file with its check counts. A 0.1.0 file has no resolved config.
 */
export function currentConfig(eventId: string) {
  const ev = loadV2Event(eventId);
  const applied = readApplied(ev.dir);
  const file = { format: ev.format, check: checkSummary(ev.diagnostics), config: ev.config };
  if (applied) {
    return { event: eventId, source: "applied", revision: applied.revision, config_hash: applied.config_hash, applied_at: applied.applied_at, config: applied.config, file_check: { errors: file.check.errors, warnings: file.check.warnings } };
  }
  return { event: eventId, source: "file", revision: null, format: file.format, ...file.check, config: file.config };
}

export function registerResources(server: McpServer): void {
  server.registerResource(
    "event_schema",
    "hackathon://schema/event",
    { title: "event.yaml JSON Schema", description: "JSON Schema (2020-12) of one config file (profile or event layer, schema 2): every key optional, null deletes, add/remove/update/append directives.", mimeType: "application/json" },
    async (uri) => json(uri, configJsonSchema()),
  );
  server.registerResource(
    "formula_reference",
    "hackathon://formula/reference",
    { title: "Formula reference", description: "Scoring formula language: grammar, limits, functions, variables, warning and error codes, examples.", mimeType: "application/json" },
    async (uri) => json(uri, formulaReference()),
  );
  server.registerResource(
    "config_current",
    new ResourceTemplate("hackathon://config/current/{event}", {
      list: async () => ({ resources: eventIds().map((id) => ({ uri: `hackathon://config/current/${id}`, name: `config_current ${id}`, mimeType: "application/json" })) }),
    }),
    { title: "Current event config", description: "The event's current config: the applied revision if there is one, otherwise the resolved event.yaml with its check counts.", mimeType: "application/json" },
    async (uri, vars) => {
      const id = String(vars.event ?? "");
      if (!EVENT_ID_RE.test(id)) throw new Error(`Invalid event id "${id}".`);
      return json(uri, currentConfig(id));
    },
  );
}
