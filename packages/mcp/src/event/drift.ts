// doctor section drift (SPEC 5.3, CFG-6, M3 J): the revision and hashes of the config in its three places (the
// source in the event folder, the sheet's _config, the site's event.json) and the folder's applied record, and what
// to do when they disagree.
import { buildEventJson } from "@simple-hackathon/core";
import { errorMessage } from "../github/api.js";
import { sheetState, siteState, targets, type SiteDeps } from "../site/publish.js";
import { readApplied } from "./plan.js";
import { loadV2Event } from "./source.js";

export async function driftCheck(event: string, actor: string, deps: SiteDeps = {}) {
  const ev = loadV2Event(event);
  const local = readApplied(ev.dir);
  const problems: string[] = [];
  const next: string[] = [];
  const read = async <T>(f: () => Promise<T>): Promise<T | { error: string }> => {
    try {
      return await f();
    } catch (e) {
      return { error: errorMessage(e) };
    }
  };
  const t = targets(event, actor);
  const sheetRead = t ? await read(() => sheetState(t)) : null;
  const sheet = sheetRead && !("error" in sheetRead) ? { revision: sheetRead.revision, public_hash: sheetRead.public_hash } : sheetRead;
  const site = t?.site ? await read(() => siteState(t.site!, deps)) : null;
  // The applied revision: the sheet's for a bound event (any operator's PC wrote it), else the folder's applied/.
  const applied = sheet && !("error" in sheet) ? sheet : local ? { revision: local.revision, public_hash: local.public_hash } : null;
  const source = ev.config && ev.errors === 0 ? buildEventJson(ev.config).config_hash : null;
  if (!source) problems.push("event.yaml does not pass the check; event_get lists the errors.");
  else if (source !== applied?.public_hash) next.push("event.yaml differs from the applied revision: event_plan, then plan_apply.");
  for (const [where, x] of [["sheet's _config", sheet], ["site's event.json", site]] as const) {
    if (x && "error" in x) problems.push(`The ${where} could not be read: ${x.error}`);
  }
  if (site && !("error" in site) && applied && (site.revision !== applied.revision || site.config_hash !== applied.public_hash)) {
    problems.push(`The site's event.json is at revision ${site.revision}, the sheet at ${applied.revision}${site.revision === applied.revision ? " with other content" : ""}.`);
    next.push("event_plan, then plan_apply: it writes the site at the sheet's revision.");
  }
  if (!t) next.push("No backend yet: backend_plan or event_init_plan binds one; until then the folder's applied/ is the applied revision.");
  else if (!t.site) next.push("No site repository yet: event_init_plan makes it.");
  return {
    source: { public_hash: source },
    sheet: sheet ?? "not bound",
    site: site ?? (t ? "no site repository" : "not bound"),
    folder_copy: local ? { revision: local.revision, public_hash: local.public_hash } : null,
    in_sync: problems.length === 0 && next.length === 0,
    problems,
    next,
  };
}
