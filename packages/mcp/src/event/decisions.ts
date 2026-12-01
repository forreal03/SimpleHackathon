// decisions_plan (SPEC 10.3, 10.4, 17 item 12): a decision patch Claude extracted from a document becomes a plan
// that writes event.yaml and the applied revision. Teams and staff go to the event sheet's teams and staff tabs when
// the event has one (M3 K); otherwise they are only checked. The plan and the audit log keep the source file's name,
// its kind, each locator and a hash of each quote, never the document or the quotes themselves.
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  applyDecisions,
  buildEventJson,
  checkFile,
  checkRosterDecisions,
  chooseLayer,
  diffConfigs,
  editYaml,
  hashOf,
  prizeTotal,
  type DecisionEdit,
  type DecisionPatch,
  type LayerChoice,
  type ResolvedConfig,
} from "@simple-hackathon/core";
import { eventIds, homeDir } from "../config/load.js";
import { maskEmail, sha256, untrusted, UserError, writeAtomic } from "../lib/util.js";
import { unknownOp, type Change, type PlanKind } from "../plans/engine.js";
import { V010_NOTE } from "./get.js";
import { appliedOf, eventPlan, notShippedTurnedOn, type EventCtx } from "./plan.js";
import { configErrors, loadV2Event } from "./source.js";
import { hide, rosterChanges, writeRoster, type RosterDecisions, type RosterOp } from "../google/roster.js";
import { readBinding } from "../google/binding.js";

const QUOTE_FILES = new Set([".md", ".txt", ".csv", ".json", ".yaml", ".yml", ".html"]);
const MAX_QUOTE_FILE = 2 * 1024 * 1024;

type Config = Pick<DecisionPatch["decisions"], "rules" | "schedule" | "prizes" | "content">;
type QuoteCheck = "found" | "not_found" | "not_checked";

/** What the plan stores: the config side with hashed quotes, the masked roster side, and the quote results. */
export interface DecisionsInput {
  source: { file: string; kind: DecisionPatch["source"]["kind"] };
  decisions: Config;
  quotes: { checked: boolean; note?: string; by_ref: Record<string, QuoteCheck> };
  budget_total?: number;
  deferred: { teams: { team: string; track: string; members: string[] }[]; staff: { email: string; role: string; tracks?: string[] }[]; problems: string[] };
  /** What the sheet gets, people as hide(email) (the state DB holds no email). */
  roster: RosterDecisions;
  unresolved: { topic: string; note?: string }[];
  skipped?: { count: number; examples: string[] };
}

const norm = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();

/** The source as a local text file inside the event folder or the home folder, or why it cannot be read. */
function sourceText(dir: string, file: string): { text: string } | { note: string } {
  const home = path.resolve(homeDir());
  const candidates = path.isAbsolute(file) ? [file] : [path.join(dir, file), path.join(home, file)];
  const found = candidates.map((f) => path.resolve(f)).find((f) => existsSync(f));
  if (!found) return { note: "원본 파일을 대회 폴더나 홈 폴더에서 찾지 못해 인용을 대조하지 않았습니다." };
  const inside = (root: string) => !path.relative(root, found).startsWith("..") && !path.isAbsolute(path.relative(root, found));
  if (!inside(path.resolve(dir)) && !inside(home)) return { note: "원본 파일이 대회 폴더와 홈 폴더 밖에 있어 읽지 않았습니다." };
  if (!QUOTE_FILES.has(path.extname(found).toLowerCase())) return { note: `${path.extname(found) || "확장자 없는"} 파일은 인용을 대조하지 않습니다(${[...QUOTE_FILES].join(" ")}만).` };
  const st = statSync(found);
  if (!st.isFile() || st.size > MAX_QUOTE_FILE) return { note: "원본이 파일이 아니거나 2 MB보다 커서 인용을 대조하지 않았습니다." };
  return { text: norm(readFileSync(found, "utf8")) };
}

/** Turns the tool's patch into the plan input: quotes checked against the source, then replaced by their hashes. */
export function decisionsInput(dir: string, patch: DecisionPatch, cfg: ResolvedConfig | null): DecisionsInput {
  const d = patch.decisions;
  const src = sourceText(dir, patch.source.file);
  const by_ref: Record<string, QuoteCheck> = {};
  const hashed = <T extends { evidence: { locator: string; quote: string } }>(list: T[], name: string): T[] =>
    list.map((x, i) => {
      by_ref[`${name}[${i}]`] = "text" in src ? (src.text.includes(norm(x.evidence.quote)) ? "found" : "not_found") : "not_checked";
      return { ...x, evidence: { locator: x.evidence.locator, quote: `sha256:${sha256(x.evidence.quote)}` } };
    });
  const decisions = { rules: hashed(d.rules, "rules"), schedule: hashed(d.schedule, "schedule"), prizes: hashed(d.prizes, "prizes"), content: hashed(d.content, "content") };
  hashed(d.teams, "teams");
  hashed(d.staff, "staff");
  return {
    source: { file: untrusted(path.basename(patch.source.file), 120), kind: patch.source.kind },
    decisions,
    quotes: { checked: "text" in src, ...("note" in src ? { note: src.note } : {}), by_ref },
    ...(patch.budget_total ? { budget_total: patch.budget_total.amount } : {}),
    deferred: {
      teams: d.teams.map((t) => ({ team: untrusted(t.team.no, 16), track: t.track, members: t.members.map((m) => ("email" in m ? maskEmail(m.email) : `application ${untrusted(m.application_id, 64)}`) + (m.role === "leader" ? " (조장)" : "")) })),
      staff: d.staff.map((s) => ({ email: maskEmail(s.email), role: s.role, ...(s.tracks ? { tracks: s.tracks } : {}) })),
      problems: [...(cfg ? checkRosterDecisions(cfg, d) : []), ...(d.teams.some((t) => t.members.some((m) => !("email" in m))) ? ["application_id는 시트에 없으므로 팀원은 이메일로 적어 주세요."] : [])],
    },
    roster: {
      teams: d.teams.map((t) => ({ team: untrusted(t.team.no, 16), track: t.track, members: t.members.flatMap((m) => ("email" in m ? [{ email: hide(m.email), role: m.role ?? "member" }] : [])) })),
      staff: d.staff.map((s) => ({ email: hide(s.email), role: s.role, tracks: s.tracks ?? [] })),
    },
    unresolved: patch.unresolved.map((u) => ({ topic: untrusted(u.topic, 200), ...(u.note ? { note: untrusted(u.note, 500) } : {}) })),
    ...(patch.skipped ? { skipped: { count: patch.skipped.count, examples: patch.skipped.examples.map((e) => untrusted(e, 100)) } } : {}),
  };
}

/** Whether `file` is inside `root` (both absolute). */
function inside(root: string, file: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Why an organisation-wide edit stays in event.yaml, in the result's words. */
function layerReason(choice: LayerChoice): { layer_note?: string } {
  if (choice.reason === "no_profile") return { layer_note: "조직 공통 설정이지만 이 대회가 작업 폴더의 profile을 쓰지 않아 event.yaml에 씁니다." };
  if (choice.reason === "event_sets_it") return { layer_note: "조직 공통 설정이지만 event.yaml이 이 값을 직접 정하고 있어 event.yaml에 씁니다." };
  return {};
}

/**
 * The other events of the work folder that extend `profileFile`. Each is checked with the edited profile; one that
 * would get more errors than it has now stops the plan (a profile change must not break another event, CFG-3).
 */
export function othersUsing(eventId: string, profileFile: string, texts: Record<string, string>): string[] {
  const out: string[] = [];
  for (const id of eventIds()) {
    if (id === eventId) continue;
    const file = path.join(homeDir(), "events", id, "event.yaml");
    const before = checkFile(file, { home: homeDir() });
    if (!before.files.some((f) => f.path === profileFile)) continue;
    const after = checkFile(file, { home: homeDir(), texts });
    const errors = (c: typeof before) => c.diagnostics.filter((d) => d.severity === "error").length;
    if (errors(after) > errors(before)) throw configErrors(after.diagnostics, `events/${id}/event.yaml (it extends the same profile) with this profile change`);
    out.push(id);
  }
  return out;
}

type Op = "write_profile_yaml" | "write_event_yaml" | "write_revision" | RosterOp;

export const decisionsPlan: PlanKind<DecisionsInput, Op, EventCtx> = {
  kind: "decisions",
  codePrefix: "DEC",

  async compute(ctx, input) {
    const ev = loadV2Event(ctx.ev.id);
    if (ev.format === "0.1.0") throw new UserError(V010_NOTE);
    if (!ev.config || ev.errors > 0) throw configErrors(ev.diagnostics, `events/${ev.id}/event.yaml`);
    const text = readFileSync(ev.file, "utf8");
    const out = applyDecisions(text, ev.config, input.decisions);

    const high = out.edits.flatMap((e) => (e.high_impact ? [e.high_impact] : []));
    const bound = !!readBinding(ev.id)?.web_app_url;
    const staffHigh = input.deferred.staff.map((s) => `${s.role} ${s.email} 추가${bound ? "" : "(대회 시트가 생기면 반영)"}`);
    const warnings: string[] = [];
    if (high.length) warnings.push(`높은 영향: ${high.join(", ")}. 참가자와 운영 흐름이 바뀝니다.`);
    warnings.push(...out.refused.map((r) => `${r.ref} ${r.path}: ${r.reason}`));
    const notFound = Object.entries(input.quotes.by_ref).filter(([, v]) => v === "not_found").map(([k]) => k);
    if (notFound.length) warnings.push(`원본에서 인용을 찾지 못한 결정: ${notFound.join(", ")}. 원본과 다시 맞춰 보세요.`);

    let next: ResolvedConfig = ev.config;
    const changes: Change<Op>[] = [];
    // CFG-3: an organisation-wide edit goes into the work folder's profile the event extends (the nearest one).
    const profileFile = ev.files.map((f) => f.path).find((f) => inside(path.join(homeDir(), "profiles"), f)) ?? null;
    const layered = out.edits.map((e) => ({ e, choice: chooseLayer(e.path, text, profileFile !== null) }));
    const toEvent = layered.filter((x) => x.choice.layer === "event").map((x) => x.e);
    const toProfile = layered.filter((x) => x.choice.layer === "profile").map((x) => x.e);
    const profileRel = profileFile ? path.relative(homeDir(), profileFile).split(path.sep).join("/") : null;
    let sharing: string[] = [];
    if (out.edits.length > 0) {
      const eventText = toProfile.length ? editYaml(text, toEvent) : out.text;
      const profileText = profileFile && toProfile.length ? readFileSync(profileFile, "utf8") : null;
      const texts = profileFile && profileText !== null ? { [profileFile]: editYaml(profileText, toProfile) } : undefined;
      const checked = checkFile(ev.file, { home: homeDir(), entryText: eventText, ...(texts ? { texts } : {}) });
      if (!checked.config || checked.diagnostics.some((x) => x.severity === "error")) throw configErrors(checked.diagnostics, "event.yaml with these decisions");
      next = checked.config;
      warnings.push(...notShippedTurnedOn(ev.config, next));
      warnings.push(...checked.diagnostics.filter((x) => x.severity === "warning").map((x) => `[${x.id}] ${x.path}: ${x.message}`));
      if (texts && profileFile && profileText !== null) {
        sharing = othersUsing(ev.id, profileFile, texts);
        changes.push({
          op: "write_profile_yaml",
          target: profileRel!,
          summary: `조직 공통 설정 ${toProfile.length}건을 ${profileRel}에 씁니다(${[...new Set(toProfile.map((e) => e.path))].join(", ")}). 이 profile을 쓰는 다른 대회${sharing.length ? `(${sharing.join(", ")})` : ""}에도 적용됩니다.`,
          params: { file: profileRel, base_sha: sha256(profileText), target_sha: sha256(texts[profileFile]!), edits: toProfile.map((e) => ({ path: e.path, value: e.value })) },
        });
        if (sharing.length) warnings.push(`${profileRel}은(는) 대회 ${sharing.join(", ")}도 씁니다. 그 대회들은 검사를 통과했고 반영본은 각 대회의 event_plan으로 바꿉니다.`);
      }
      if (toEvent.length) {
        changes.push({
          op: "write_event_yaml",
          target: "event.yaml",
          summary: `${high.length ? `[높은 영향: ${high.join(", ")}] ` : ""}event.yaml에 결정 ${toEvent.length}건을 씁니다(${[...new Set(toEvent.map((e) => e.path.split(".").slice(0, 2).join(".")))].join(", ")}).`,
          params: { base_sha: sha256(text), target_sha: sha256(eventText), edits: toEvent.map((e: DecisionEdit) => ({ path: e.path, value: e.value })) },
        });
      }
      const { bound, applied, comparable } = await appliedOf(ctx, ev.id);
      if (diffConfigs(applied?.config ?? null, comparable(next)).length > 0) {
        const rev = (applied?.revision ?? 0) + 1;
        changes.push({
          op: "write_revision",
          target: `revision ${rev}`,
          summary: `바뀐 설정을 revision ${rev}(으)로 ${bound ? "대회 시트의 _config와 사이트의 event.json, " : ""}반영본(applied/)에 씁니다.`,
          params: { base: { revision: applied?.revision ?? 0 }, target: { revision: rev, config_hash: hashOf(next), public_hash: buildEventJson(next).config_hash } },
        });
      }
    }
    if (input.deferred.problems.length) warnings.push(`팀·스태프 검사에서 문제 ${input.deferred.problems.length}건: info.deferred.problems를 보세요. 고칠 때까지 시트에 쓰지 않습니다.`);
    // Staff first: the approval prompt shows the high-impact line before the rest (DEC-7).
    if (bound && !input.deferred.problems.length) changes.unshift(...(await rosterChanges(ctx, input.roster)));
    if (input.budget_total !== undefined) {
      const total = prizeTotal(next);
      if (total > input.budget_total) warnings.push(`상금 합계 ${total.toLocaleString("ko-KR")}이(가) 예산 ${input.budget_total.toLocaleString("ko-KR")}보다 큽니다(팀마다 amount를 받습니다, D114).`);
    }
    return {
      changes,
      warnings,
      info: {
        source: input.source,
        layer: toProfile.length && toEvent.length ? "profile+event" : toProfile.length ? "profile" : "event",
        ...(profileRel ? { profile: profileRel } : {}),
        ...(sharing.length ? { profile_shared_with: sharing } : {}),
        edits: layered.map(({ e, choice }) => ({ ref: e.ref, path: e.path, value: e.value, layer: choice.layer, ...layerReason(choice), quote: input.quotes.by_ref[e.ref] ?? "not_checked" })),
        refused: out.refused,
        high_impact: [...high, ...staffHigh],
        quotes: { checked: input.quotes.checked, ...(input.quotes.note ? { note: input.quotes.note } : {}) },
        deferred: { note: bound ? "팀과 스태프는 대회 시트의 teams·staff 탭에 씁니다." : "대회 시트가 없어 팀과 스태프는 검사만 했습니다. event_init_plan으로 시트를 만든 뒤 다시 계획하면 씁니다.", ...input.deferred },
        unresolved: input.unresolved,
        ...(input.skipped ? { skipped: input.skipped } : {}),
        ...(input.budget_total !== undefined ? { prize_total: prizeTotal(next), budget_total: input.budget_total } : {}),
      },
    };
  },

  async execute(ctx, change, scratch) {
    switch (change.op) {
      case "write_profile_yaml": {
        const { file: rel, base_sha, target_sha, edits } = change.params as { file: string; base_sha: string; target_sha: string; edits: { path: string; value: unknown }[] };
        const file = path.resolve(homeDir(), rel);
        if (!inside(path.join(homeDir(), "profiles"), file)) throw new UserError(`${rel} is not a profile of the work folder.`);
        const text = readFileSync(file, "utf8");
        if (sha256(text) !== base_sha) throw new UserError(`${rel} changed while the plan was being applied. Nothing was written; make a new plan.`);
        const next = editYaml(text, edits);
        if (sha256(next) !== target_sha) throw new UserError(`The edits did not give the planned ${rel}. Nothing was written; make a new plan.`);
        writeAtomic(file, next);
        return `wrote ${edits.length} organisation-wide decision(s) into ${rel}`;
      }
      case "write_event_yaml": {
        const { base_sha, target_sha, edits } = change.params as { base_sha: string; target_sha: string; edits: { path: string; value: unknown }[] };
        const file = path.join(ctx.dir, "event.yaml");
        const text = readFileSync(file, "utf8");
        if (sha256(text) !== base_sha) throw new UserError("event.yaml changed while the plan was being applied. Nothing was written; make a new plan.");
        const next = editYaml(text, edits);
        if (sha256(next) !== target_sha) throw new UserError("The edits did not give the planned event.yaml. Nothing was written; make a new plan.");
        writeAtomic(file, next);
        scratch.set("event.yaml", true);
        return `wrote ${edits.length} decision(s) into event.yaml`;
      }
      case "write_revision":
        return eventPlan.execute(ctx, change as Change<"write_revision">, scratch);
      case "write_teams":
      case "write_staff":
        return writeRoster(ctx, change as Change<RosterOp>);
      default:
        return unknownOp(change.op);
    }
  },
};
