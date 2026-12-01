// event_init_plan (SPEC 3 S1, 8.4 #7, 12.1, SITE-15, M3 J): one plan that opens an event. From a past event it first
// copies that event.yaml under the new id (then call again for the rest). With event.yaml in place it makes the site
// repository and turns Pages on, makes the backend (backend_plan create's steps) and writes the first revision to the
// sheet and the site. Every step is worked out from what exists (GitHub, binding.json), so an apply that stopped,
// for example at the sheet's 연결 approval, continues where it was.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { eventDir } from "../config/load.js";
import { appliedOf, eventPlan } from "../event/plan.js";
import { loadV2Event } from "../event/source.js";
import type { GhApi } from "../github/api.js";
import { githubFor } from "../github/client.js";
import { readBinding, writeBinding } from "../google/binding.js";
import { UserError, writeAtomic } from "../lib/util.js";
import { siteState } from "../site/publish.js";
import { backendPlan, type BackendCtx } from "./backend.js";
import { unknownOp, type Change, type PlanKind } from "./engine.js";

export interface InitInput {
  from_event?: string;
  org?: string;
  repo?: string;
}
type Op = "copy_config" | "site_repo" | "pages" | "project" | "push" | "version" | "deploy" | "health" | "first_revision";
type InitCtx = BackendCtx;

const change = (op: Op, target: string, summary: string, params: Record<string, unknown> = {}): Change<Op> => ({ op, target, summary, params });

/** The site repository: binding.json's, else org/repo from the input or the config's github.org and the event id. */
function siteOf(event: string, input: InitInput) {
  const bound = readBinding(event)?.site;
  if (bound) return { org: bound.repo.split("/")[0]!, repo: bound.repo.split("/")[1]!, bound: true };
  const org = input.org ?? (loadV2Event(event).config?.github as { org?: string } | undefined)?.org;
  if (!org) throw new UserError("Give org (the GitHub org that holds the site repository), or set github.org in event.yaml.");
  return { org, repo: input.repo ?? event, bound: false };
}
const ghFor = async (ctx: InitCtx, org: string): Promise<GhApi> => ctx.site?.gh ?? (await githubFor(org));

async function steps(ctx: InitCtx, input: InitInput) {
  const event = ctx.ev.id;
  const file = path.join(eventDir(event), "event.yaml");
  if (!existsSync(file)) {
    if (!input.from_event) throw new UserError(`events/${event}/event.yaml does not exist. Start it with setup_wizard action init (a preset), or give from_event to copy a past event.`);
    if (!existsSync(path.join(eventDir(input.from_event), "event.yaml"))) throw new UserError(`No past event "${input.from_event}" in this work folder.`);
    return { changes: [change("copy_config", "event.yaml", `지난 대회 ${input.from_event}의 event.yaml을 ${event}로 복사합니다(event.id 바꿈). 일정과 이름을 고친 뒤 event_init_plan을 다시 부르면 사이트와 백엔드를 만듭니다.`, { from: input.from_event })], warnings: [], info: {} };
  }
  const ev = loadV2Event(event);
  if (!ev.config || ev.errors > 0) throw new UserError(`events/${event}/event.yaml has check errors; event_get lists them. Fix them first.`);
  const changes: Change<Op>[] = [];
  const warnings: string[] = [];
  const site = siteOf(event, input);
  const gh = await ghFor(ctx, site.org);
  const repo = await gh.getRepo(site.repo);
  if (!site.bound) changes.push(change("site_repo", `${site.org}/${site.repo}`, repo ? `기존 저장소 ${site.org}/${site.repo}를 대회 사이트로 씁니다.` : `공개 저장소 ${site.org}/${site.repo}를 만들어 대회 사이트로 씁니다.`, { org: site.org, repo: site.repo }));
  if (repo?.private) warnings.push(`${site.org}/${site.repo}는 비공개 저장소입니다. 무료 org에서는 Pages가 공개 저장소에서만 됩니다.`);
  if (!repo || !(await gh.getPages(site.repo)) || !readBinding(event)?.site?.url) changes.push(change("pages", `${site.org}/${site.repo}`, "GitHub Pages를 켜고 사이트 주소를 바인딩에 적습니다."));
  const b = readBinding(event);
  if (!b?.deployment_id || b.pending_health) {
    const backend = await backendPlan.compute(ctx, { action: "create" });
    changes.push(...(backend.changes as Change<Op>[]));
    warnings.push(...backend.warnings);
  }
  // The first revision: until the operator has connected this PC, the sheet cannot be read, so it stays in the plan.
  let first = true;
  if (b?.web_app_url && b.site?.url) {
    try {
      const { sheet } = await appliedOf(ctx, event);
      first = !sheet?.revision || (await siteState(b.site, ctx.site ?? {})).revision === 0;
    } catch {
      first = true;
    }
  }
  if (first) changes.push(change("first_revision", "revision", "설정을 시트의 _config와 사이트의 event.json에 처음 씁니다. 그 전에 시트 메뉴 SimpleHackathon › 연결로 승인하고 setup_wizard action google에 연결 코드를 넣어야 합니다."));
  return { changes, warnings, info: { site: `${site.org}/${site.repo}`, steps: changes.map((c) => c.op) } };
}

export const initPlan: PlanKind<InitInput, Op, InitCtx> = {
  kind: "event_init",
  codePrefix: "INIT",
  compute: steps,
  async execute(ctx, c, scratch) {
    const event = ctx.ev.id;
    switch (c.op) {
      case "copy_config": {
        const doc = YAML.parseDocument(readFileSync(path.join(eventDir(String(c.params.from)), "event.yaml"), "utf8"));
        doc.setIn(["event", "id"], event);
        mkdirSync(eventDir(event), { recursive: true });
        writeAtomic(path.join(eventDir(event), "event.yaml"), doc.toString());
        return "copied; fix the dates and the name, then call event_init_plan again";
      }
      case "site_repo": {
        const { org, repo } = c.params as { org: string; repo: string };
        const gh = await ghFor(ctx, org);
        if (!(await gh.getRepo(repo))) await gh.createRepo(repo, false, `${event} participant site (simple-hackathon-ops)`);
        const info = await gh.getRepo(repo);
        writeBinding(event, { site: { repo: `${org}/${repo}`, branch: info?.default_branch ?? "main", url: "" } });
        return `site repository ${org}/${repo}`;
      }
      case "pages": {
        const site = readBinding(event)!.site!;
        const [org, repo] = site.repo.split("/") as [string, string];
        const gh = await ghFor(ctx, org);
        const url = (await gh.getPages(repo))?.url ?? (await gh.enablePages(repo, site.branch)).url;
        writeBinding(event, { site: { ...site, url } });
        return `Pages at ${url}`;
      }
      case "first_revision": {
        const plan = await eventPlan.compute(ctx, {});
        for (const ch of plan.changes) await eventPlan.execute(ctx, ch, scratch);
        return plan.changes.length ? `${plan.changes[0]!.target} written to the sheet and the site; the site is at ${readBinding(event)?.site?.url}` : "already written";
      }
      case "project":
      case "push":
      case "version":
      case "deploy":
      case "health":
        return backendPlan.execute(ctx, c as never, scratch);
      default:
        return unknownOp(c.op);
    }
  },
};
