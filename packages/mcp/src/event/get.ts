// event_get (SPEC 12.1): the checked v2 config and what core computes from it. Read-only and offline.
import { describeEvent } from "@simple-hackathon/core";
import { checkSummary, loadV2Event } from "./source.js";

export const V010_NOTE =
  "This event.yaml is in the MCP 0.1.0 format. The 0.2.0 GitHub tools (schedule_get, teams_plan, ...) keep reading it, " +
  "but event_get, event_plan and the scoring engine need the v2 format (examples/reference-2track in the repository shows one). " +
  "Converting 0.1.0 files automatically (simple-hackathon migrate, SPEC CFG-8) comes later in 0.3.0.";

export function eventGet(eventId: string) {
  const ev = loadV2Event(eventId);
  const check = checkSummary(ev.diagnostics);
  if (ev.format === "0.1.0") return { event: ev.id, format: ev.format, check, view: null, next: V010_NOTE };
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
