// Which layer a change belongs in (SPEC CFG-3): what describes the organisation goes into the profile the event
// extends, so the next event inherits it; everything about this event stays in event.yaml.
import YAML from "yaml";

/** Config paths that describe the organisation rather than one event (dot paths, prefix match). */
export const PROFILE_PATHS: readonly string[] = [
  "event.organizers",
  "event.timezone",
  "event.locale",
  "site.logo",
  "site.accent",
  "site.contact",
  "site.google_client_id",
  "intake.identity",
  "privacy.purpose",
  "privacy.refusal",
  "privacy.contact",
  "privacy.consignment",
  "privacy.retention",
];

export type Layer = "profile" | "event";

export interface LayerChoice {
  layer: Layer;
  /** Why an organisation-wide path stays in the event layer; absent when the table decides. */
  reason?: "no_profile" | "event_sets_it";
}

const segments = (p: string) => p.split(".").map((s) => (/^\d+$/.test(s) ? Number(s) : s));

/** The layer a path belongs in by the table alone. */
export function layerOfPath(path: string): Layer {
  return PROFILE_PATHS.some((p) => path === p || path.startsWith(`${p}.`)) ? "profile" : "event";
}

/**
 * Where an edit at `path` goes: the profile when the table says so and the event extends a profile of the work
 * folder, unless event.yaml sets that place itself (then a profile value would stay hidden under it). "Sets it"
 * means the path or anything under it, or a parent that is not a map (a null or a scalar replaces the whole branch).
 */
export function chooseLayer(path: string, eventText: string, hasProfile: boolean): LayerChoice {
  if (layerOfPath(path) === "event") return { layer: "event" };
  if (!hasProfile) return { layer: "event", reason: "no_profile" };
  const doc = YAML.parseDocument(eventText);
  const parts = segments(path);
  if (doc.hasIn(parts)) return { layer: "event", reason: "event_sets_it" };
  for (let i = 1; i < parts.length; i++) {
    const node = doc.getIn(parts.slice(0, i), true);
    if (node !== undefined && !YAML.isMap(node)) return { layer: "event", reason: "event_sets_it" };
  }
  return { layer: "profile" };
}
