// The applied config in the event sheet and on the participant site at one revision (SPEC 5.3, 8.4 #7, CFG-6,
// SITE-4, M3 J). The sheet's _config goes through the backend's signed config_put; the site's event.json, page shells,
// notices.json and kit/<version>/ go into the site repository as one commit. When the commit fails after the sheet took
// the new revision, the sheet is put back to the previous one (config_put with expect), so the backend and the site
// do not disagree; when that fails too, the next plan_apply retries the commit and doctor section drift shows it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { addonShipped, buildConfigTab, buildEventJson, KIT_VERSION, type ConfigTab, type ResolvedConfig } from "@simple-hackathon/core";
import { createShells } from "../../../site/src/shell.mjs";
import type { GhApi } from "../github/api.js";
import { githubFor } from "../github/client.js";
import { operatorRequest } from "../google/backend-client.js";
import { operatorKey, readBinding, type Binding } from "../google/binding.js";
import { UserError } from "../lib/util.js";
import { packageRoot } from "../paths.js";
import { VERSION } from "../server.js";

/** Tests give a fake GitHub and the kit's site files; the server uses the GitHub App and dist/site/. */
export interface SiteDeps {
  gh?: GhApi;
  kitDir?: string;
}
export type SiteRef = NonNullable<Binding["site"]>;
export interface Remote {
  revision: number;
  config_hash: string | null;
}

/** Where the event's applied config goes: the backend (with this operator's key) and the site, when bound. */
export function targets(event: string, actor: string) {
  const b = readBinding(event);
  if (!b?.web_app_url) return null;
  const key = operatorKey(event, actor);
  if (!key) throw new UserError(`The event's backend is not connected on this PC for operator "${actor}". Run setup_wizard action google with event ${event} and enter the sheet menu's code.`);
  return { url: b.web_app_url, key, site: b.site ?? null };
}
type Targets = NonNullable<ReturnType<typeof targets>>;

export async function sheetState(t: Targets) {
  const r = await operatorRequest(t.url, t.key, { type: "config_get" });
  return { revision: Number(r.revision ?? 0), config_hash: (r.config_hash as string) ?? null, public_hash: (r.public_hash as string) ?? null, tab: (r.tab as ConfigTab | null) ?? null };
}

export async function siteRepo(site: SiteRef, deps: SiteDeps) {
  const [org = "", repo = ""] = site.repo.split("/");
  return { gh: deps.gh ?? (await githubFor(org)), repo };
}

/** event.json's revision and hash on the site's branch; revision 0 when there is none yet. */
export async function siteState(site: SiteRef, deps: SiteDeps): Promise<Remote> {
  const { gh, repo } = await siteRepo(site, deps);
  const text = await gh.getText(repo, "event.json");
  try {
    const j = text ? (JSON.parse(text) as { revision?: number; config_hash?: string }) : {};
    return { revision: Number(j.revision ?? 0), config_hash: j.config_hash ?? null };
  } catch {
    return { revision: 0, config_hash: null };
  }
}

/** The kit's site files (dist/site/ without the Node-only shell generator), by path. */
function readKit(dir: string): Map<string, string> {
  if (!existsSync(path.join(dir, "app.js"))) throw new UserError("The kit's site files (dist/site/) are missing from this installation. Reinstall the package.");
  const out = new Map<string, string>();
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(dir, rel))) {
      const p = rel ? `${rel}/${name}` : name;
      if (statSync(path.join(dir, p)).isDirectory()) walk(p);
      else if (p !== "shell.mjs" && p !== "shell.d.mts") out.set(p, readFileSync(path.join(dir, p), "utf8"));
    }
  };
  walk("");
  return out;
}

export const eventJsonText = (config: ResolvedConfig, revision: number) => `${JSON.stringify({ revision, ...buildEventJson(config) }, null, 2)}\n`;

/** One commit: event.json and the shells always; notices.json, .nojekyll and kit/<version>/ only when missing. */
export async function commitSite(config: ResolvedConfig, revision: number, site: SiteRef, endpoint: string, deps: SiteDeps, extra: { path: string; content: string }[] = []) {
  const { gh, repo } = await siteRepo(site, deps);
  const kit = readKit(deps.kitDir ?? path.join(packageRoot(), "dist", "site"));
  const strings = { ko: JSON.parse(kit.get("i18n/ko.json")!), en: JSON.parse(kit.get("i18n/en.json")!) };
  const event = { revision, ...buildEventJson(config) };
  const files = [{ path: "event.json", content: eventJsonText(config, revision) }, ...extra];
  for (const [p, html] of Object.entries(createShells({ event, strings, baseUrl: site.url, endpoint, kitVersion: KIT_VERSION }))) files.push({ path: p, content: html });
  const missing = async (p: string) => !extra.some((f) => f.path === p) && (await gh.getText(repo, p)) === null;
  if (await missing(`kit/${KIT_VERSION}/app.js`)) for (const [p, content] of kit) files.push({ path: `kit/${KIT_VERSION}/${p}`, content });
  if (await missing("notices.json")) files.push({ path: "notices.json", content: "[]\n" });
  if (await missing(".nojekyll")) files.push({ path: ".nojekyll", content: "" });
  return gh.commitFiles(repo, site.branch, files, `event.json revision ${revision} (simple-hackathon-ops ${KIT_VERSION})`);
}

/**
 * Writes `config` as `revision` to the sheet, then the site, skipping a place that already holds exactly that revision
 * (so a stopped apply continues). The sheet is the authority: a site changed by hand is written over.
 */
export async function publish(event: string, actor: string, config: ResolvedConfig, revision: number, deps: SiteDeps): Promise<string> {
  const t = targets(event, actor);
  if (!t) throw new UserError("The event has no backend; nothing to publish.");
  const missing = Object.entries(config.addons).filter(([id, a]) => (a as { enabled?: boolean }).enabled && !addonShipped(id, VERSION)).map(([id]) => id);
  if (missing.length) throw new UserError(`This kit version does not have the add-on(s) ${missing.join(", ")}, so the config is not published (D99). Turn them off in event.yaml first.`);
  const tab = buildConfigTab(config, { revision });
  const sheet = await sheetState(t);
  const notes: string[] = [];
  let previous: ConfigTab | null = null;
  if (sheet.revision === revision && sheet.config_hash === tab.config_hash) notes.push(`sheet already at revision ${revision}`);
  else {
    if (sheet.revision !== revision - 1) throw new UserError(`The sheet's _config moved to revision ${sheet.revision} since this plan was made (another operator?). Nothing was written; make a new plan.`);
    await operatorRequest(t.url, t.key, { type: "config_put", tab, expect: sheet.revision });
    previous = sheet.tab;
    notes.push(`sheet _config revision ${revision}`);
  }
  if (!t.site) return `${notes.join("; ")}; no site repository yet (event_init_plan makes it)`;
  const site = await siteState(t.site, deps);
  if (site.revision === revision && site.config_hash === tab.public_hash) return `${notes.join("; ")}; site already at revision ${revision}`;
  if (site.revision >= revision) notes.push(`site had revision ${site.revision} from elsewhere, written over`);
  try {
    const sha = await commitSite(config, revision, t.site, t.url, deps);
    return `${notes.join("; ")}; site commit ${sha.slice(0, 7)} (Pages shows it in a minute or two)`;
  } catch (err) {
    const why = (err as Error).message;
    const retry = "The sheet is ahead of the site; call event_plan again and apply that plan, which writes the site at the sheet's revision (doctor section drift shows the state).";
    if (!previous) throw new UserError(`The site commit failed (${why}). ${retry}`);
    try {
      await operatorRequest(t.url, t.key, { type: "config_put", tab: previous, expect: revision });
    } catch (back) {
      throw new UserError(`The site commit failed (${why}) and putting the sheet back to revision ${previous.revision} failed too (${(back as Error).message}). ${retry}`);
    }
    throw new UserError(`The site commit failed (${why}), so the sheet was put back to revision ${previous.revision}. Nothing changed; call plan_apply again with the same plan.`);
  }
}
