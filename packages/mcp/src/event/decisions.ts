// decisions_plan (SPEC 10.3, 10.4, 17 item 12): a decision patch Claude extracted from a document becomes a plan
// that writes event.yaml and the applied revision. Teams and staff are checked and shown but wait for the event
// sheet (M3). The plan and the audit log keep the source file's name, its kind, each locator and a hash of each
// quote, never the document or the quotes themselves.
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  applyDecisions,
  buildEventJson,
  checkFile,
  checkRosterDecisions,
  diffConfigs,
  editYaml,
  hashOf,
  prizeTotal,
  type DecisionEdit,
  type DecisionPatch,
  type ResolvedConfig,
} from "@simple-hackathon/core";
import { homeDir } from "../config/load.js";
import { maskEmail, sha256, untrusted, UserError } from "../lib/util.js";
import { unknownOp, type Change, type PlanKind } from "../plans/engine.js";
import { V010_NOTE } from "./get.js";
import { eventPlan, readApplied, type EventCtx } from "./plan.js";
import { loadV2Event } from "./source.js";

const QUOTE_FILES = new Set([".md", ".txt", ".csv", ".json", ".yaml", ".yml", ".html"]);
const MAX_QUOTE_FILE = 2 * 1024 * 1024;
const MAX_ERRORS_LISTED = 20;

type Config = Pick<DecisionPatch["decisions"], "rules" | "schedule" | "prizes" | "content">;
type QuoteCheck = "found" | "not_found" | "not_checked";

/** What the plan stores: the config side with hashed quotes, the masked roster side, and the quote results. */
export interface DecisionsInput {
  source: { file: string; kind: DecisionPatch["source"]["kind"] };
  decisions: Config;
  quotes: { checked: boolean; note?: string; by_ref: Record<string, QuoteCheck> };
  budget_total?: number;
  deferred: { teams: { team: string; track: string; members: string[] }[]; staff: { email: string; role: string; tracks?: string[] }[]; problems: string[] };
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
      problems: cfg ? checkRosterDecisions(cfg, d) : [],
    },
    unresolved: patch.unresolved.map((u) => ({ topic: untrusted(u.topic, 200), ...(u.note ? { note: untrusted(u.note, 500) } : {}) })),
    ...(patch.skipped ? { skipped: { count: patch.skipped.count, examples: patch.skipped.examples.map((e) => untrusted(e, 100)) } } : {}),
  };
}

function errorsOf(ev: { diagnostics: { severity: string; id: string; code?: string; path: string; message: string }[] }, what: string): UserError {
  const errors = ev.diagnostics.filter((x) => x.severity === "error");
  return new UserError(
    `${what} has ${errors.length} error(s), so no plan was made:\n` +
      errors
        .slice(0, MAX_ERRORS_LISTED)
        .map((x) => `  - [${x.id}${x.code ? ` ${x.code}` : ""}] ${x.path}: ${x.message}`)
        .join("\n"),
  );
}

/** event.yaml through a temp file and rename, so a reader never sees half a file. */
function writeText(file: string, text: string) {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

type Op = "write_event_yaml" | "write_revision";

export const decisionsPlan: PlanKind<DecisionsInput, Op, EventCtx> = {
  kind: "decisions",
  codePrefix: "DEC",

  async compute(ctx, input) {
    const ev = loadV2Event(ctx.ev.id);
    if (ev.format === "0.1.0") throw new UserError(V010_NOTE);
    if (!ev.config || ev.errors > 0) throw errorsOf(ev, `events/${ev.id}/event.yaml`);
    const text = readFileSync(ev.file, "utf8");
    const out = applyDecisions(text, ev.config, input.decisions);

    const high = out.edits.flatMap((e) => (e.high_impact ? [e.high_impact] : []));
    const staffHigh = input.deferred.staff.map((s) => `${s.role} ${s.email} 추가(M3에서 반영)`);
    const warnings: string[] = [];
    if (high.length) warnings.push(`높은 영향: ${high.join(", ")}. 참가자와 운영 흐름이 바뀝니다.`);
    warnings.push(...out.refused.map((r) => `${r.ref} ${r.path}: ${r.reason}`));
    const notFound = Object.entries(input.quotes.by_ref).filter(([, v]) => v === "not_found").map(([k]) => k);
    if (notFound.length) warnings.push(`원본에서 인용을 찾지 못한 결정: ${notFound.join(", ")}. 원본과 다시 맞춰 보세요.`);

    let next: ResolvedConfig = ev.config;
    const changes: Change<Op>[] = [];
    if (out.edits.length > 0) {
      const checked = checkFile(ev.file, { home: homeDir(), entryText: out.text });
      if (!checked.config || checked.diagnostics.some((x) => x.severity === "error")) throw errorsOf(checked, "event.yaml with these decisions");
      next = checked.config;
      warnings.push(...checked.diagnostics.filter((x) => x.severity === "warning").map((x) => `[${x.id}] ${x.path}: ${x.message}`));
      changes.push({
        op: "write_event_yaml",
        target: "event.yaml",
        summary: `${high.length ? `[높은 영향: ${high.join(", ")}] ` : ""}event.yaml에 결정 ${out.edits.length}건을 씁니다(${[...new Set(out.edits.map((e) => e.path.split(".").slice(0, 2).join(".")))].join(", ")}).`,
        params: { base_sha: sha256(text), target_sha: sha256(out.text), edits: out.edits.map((e: DecisionEdit) => ({ path: e.path, value: e.value })) },
      });
      const applied = readApplied(ev.dir);
      if (diffConfigs(applied?.config ?? null, next).length > 0) {
        const rev = (applied?.revision ?? 0) + 1;
        changes.push({
          op: "write_revision",
          target: `revision ${rev}`,
          summary: `바뀐 설정을 revision ${rev}(으)로 반영본(applied/)에 씁니다.`,
          params: { base: { revision: applied?.revision ?? 0 }, target: { revision: rev, config_hash: hashOf(next), public_hash: buildEventJson(next).config_hash } },
        });
      }
    }
    if (input.deferred.problems.length) warnings.push(`팀·스태프 검사에서 문제 ${input.deferred.problems.length}건: info.deferred.problems를 보세요.`);
    if (input.budget_total !== undefined) {
      const total = prizeTotal(next);
      if (total > input.budget_total) warnings.push(`상금 합계 ${total.toLocaleString("ko-KR")}이(가) 예산 ${input.budget_total.toLocaleString("ko-KR")}보다 큽니다(팀마다 amount를 받습니다, D114).`);
    }
    return {
      changes,
      warnings,
      info: {
        source: input.source,
        edits: out.edits.map((e) => ({ ref: e.ref, path: e.path, value: e.value, quote: input.quotes.by_ref[e.ref] ?? "not_checked" })),
        refused: out.refused,
        high_impact: [...high, ...staffHigh],
        quotes: { checked: input.quotes.checked, ...(input.quotes.note ? { note: input.quotes.note } : {}) },
        deferred: { note: "팀과 스태프는 대회 시트가 생기는 M3에서 반영합니다. 지금은 검사만 했습니다.", ...input.deferred },
        unresolved: input.unresolved,
        ...(input.skipped ? { skipped: input.skipped } : {}),
        ...(input.budget_total !== undefined ? { prize_total: prizeTotal(next), budget_total: input.budget_total } : {}),
      },
    };
  },

  async execute(ctx, change, scratch) {
    switch (change.op) {
      case "write_event_yaml": {
        const { base_sha, target_sha, edits } = change.params as { base_sha: string; target_sha: string; edits: { path: string; value: unknown }[] };
        const file = path.join(ctx.dir, "event.yaml");
        const text = readFileSync(file, "utf8");
        if (sha256(text) !== base_sha) throw new UserError("event.yaml changed while the plan was being applied. Nothing was written; make a new plan.");
        const next = editYaml(text, edits);
        if (sha256(next) !== target_sha) throw new UserError("The edits did not give the planned event.yaml. Nothing was written; make a new plan.");
        writeText(file, next);
        scratch.set("event.yaml", true);
        return `wrote ${edits.length} decision(s) into event.yaml`;
      }
      case "write_revision":
        return eventPlan.execute(ctx, change as Change<"write_revision">, scratch);
      default:
        return unknownOp(change.op);
    }
  },
};
