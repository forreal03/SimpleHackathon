// event_get (SPEC 12.1): the checked v2 config and what core computes from it. Read-only and offline.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describeEvent, migrateV010 } from "@simple-hackathon/core";
import { checkSummary, loadV2Event } from "./source.js";

export const V010_NOTE =
  "This event.yaml is in the MCP 0.1.0 format. The GitHub tools (event_get section schedule, teams_plan, ...) keep reading it, " +
  "but event_get, event_plan and the scoring engine need the v2 format. `migration` holds the same config converted to v2 " +
  "(SPEC CFG-8, the same as `simple-hackathon migrate`): show it to the operator, and with their approval save it as events/<event>/event.yaml " +
  "after filling in what MIGRATE_TODO lists. The GitHub tools read the v2 file too.";

export function eventGet(eventId: string) {
  const ev = loadV2Event(eventId);
  const check = checkSummary(ev.diagnostics);
  if (ev.format === "0.1.0") {
    const migrated = migrateV010(readFileSync(path.join(ev.dir, "event.yaml"), "utf8"));
    const migration = { yaml: migrated.yaml, diagnostics: migrated.diagnostics.map((d) => ({ severity: d.severity, code: d.code ?? d.id, path: d.path, message: d.message })) };
    return { event: ev.id, format: ev.format, check, view: null, migration, next: V010_NOTE };
  }
  if (!ev.config || ev.errors > 0) {
    return {
      event: ev.id,
      format: ev.format,
      check,
      view: null,
      next: "Fix the errors (each has a path and a message), then call event_get again. The computed views need a config without errors.",
    };
  }
  return { event: ev.id, format: ev.format, check, view: describeEvent(ev.config) };
}
