// The event sheet's roster (BE-3, M3 K). For an event bound to a backend the GitHub tools read participants and teams
// through the operator request roster_get, participants_plan action status sets selection status (APP-5) and
// decisions_plan writes its teams and staff decisions with teams_put and staff_put. Emails stay inside: what the
// tools show is masked (SPEC 12.3) and plans name people by the sha256 of their email, so the state DB never holds an
// email; the emails come back from the sheet and from what this server process was given. The backend refuses a write
// when the tab changed since the plan read it.
import type { ResolvedConfig } from "@simple-hackathon/core";
import { loadV2Event } from "../event/source.js";
import { maskEmail, normEmail, sha256, UserError } from "../lib/util.js";
import { unknownOp, type Change, type PlanCtx, type PlanKind } from "../plans/engine.js";
import type { TableReader } from "../roster/sources.js";
import { targets } from "../site/publish.js";
import { operator } from "../tools/common.js";
import { operatorRequest } from "./backend-client.js";

type Status = "applied" | "accepted" | "waitlisted" | "rejected" | "cancelled";
interface Applicant {
  email: string;
  status: Status;
  track: string;
  answers: Record<string, unknown>;
}
export interface SheetTeam {
  team: string;
  track: string;
  name: string;
  members: { email: string; role: "leader" | "member" }[];
}
export interface SheetStaff {
  email: string;
  role: string;
  tracks: string[];
}
interface Sheet {
  participants: Applicant[];
  teams: SheetTeam[];
  staff: SheetStaff[];
  teams_hash: string;
  staff_hash: string;
}

/** Email → the name a plan keeps; this process remembers the way back (plans live 15 minutes). */
const known = new Map<string, string>();
export function hide(email: string): string {
  const e = normEmail(email);
  const k = `sha256:${sha256(e)}`;
  known.set(k, e);
  return k;
}
function reveal(k: string): string {
  const e = known.get(k);
  if (!e) throw new UserError("This plan names a person this server no longer knows (it restarted after the plan was made). Make a new plan.");
  return e;
}
const masked = (k: string) => (known.has(k) ? maskEmail(known.get(k)) : "(unknown)");
/** Remembers every email of the sheet, so a plan's hashes can be turned back into them. */
function index(s: Sheet) {
  for (const e of [...s.participants.map((p) => p.email), ...s.teams.flatMap((t) => t.members.map((m) => m.email)), ...s.staff.map((x) => x.email)]) hide(e);
}

/** SET-1: only the calls that need the sheet stop, and they say how to make it. */
function remote(event: string, actor: string) {
  const t = targets(event, actor);
  if (!t) throw new UserError(`Event ${event} has no event sheet yet. event_init_plan (or backend_plan action create) makes it; then setup_wizard action google connects this PC.`);
  return t;
}

export async function readSheet(event: string, actor = operator()): Promise<Sheet> {
  const t = remote(event, actor);
  return (await operatorRequest(t.url, t.key, { type: "roster_get" })) as unknown as Sheet;
}

async function writeSheet(event: string, actor: string, body: { type: string } & Record<string, unknown>) {
  const t = remote(event, actor);
  return operatorRequest(t.url, t.key, body);
}

/** The answer keys that hold the name and the GitHub username (the intake fields' roster roles, or type github). */
function answerKeys(config: ResolvedConfig | null) {
  const fields = config?.intake.fields ?? [];
  return { name: fields.find((f) => f.roster === "name")?.key, github: (fields.find((f) => f.roster === "github_login") ?? fields.find((f) => f.type === "github"))?.key };
}

/** Who counts as a participant: everyone still in after selection (applied when the event does not select). */
const IN = new Set<string>(["applied", "accepted"]);

/** The sheet as the two tables buildRoster joins (config/load.ts SHEET_ROSTER): participants and one row per member. */
export function sheetTables(event: string): TableReader {
  let sheet: Promise<Sheet> | null = null;
  return async (name) => {
    sheet ??= readSheet(event);
    const s = await sheet;
    if (name === "participants") {
      const k = answerKeys(loadV2Event(event).config);
      const answer = (p: Applicant, key?: string) => (key && typeof p.answers[key] === "string" ? (p.answers[key] as string) : "");
      return {
        name,
        headers: ["email", "name", "github_login", "status", "track"],
        rows: s.participants.filter((p) => IN.has(p.status)).map((p) => ({ email: p.email, name: answer(p, k.name), github_login: answer(p, k.github), status: p.status, track: p.track })),
      };
    }
    return { name, headers: ["team", "email", "role", "track"], rows: s.teams.flatMap((t) => t.members.map((m) => ({ team: t.team, email: m.email, role: m.role, track: t.track }))) };
  };
}

// ── participants_plan action status (APP-5) ────────────────────────────────────────────────────

export interface StatusInput {
  status: Exclude<Status, "cancelled">;
  /** hide(email) of each applicant. */
  emails: string[];
}
const LABEL: Record<string, string> = { applied: "접수", accepted: "합격", waitlisted: "대기", rejected: "불합격" };

export const statusPlan: PlanKind<StatusInput, "status", PlanCtx> = {
  kind: "participants_status",
  codePrefix: "SEL",
  async compute(ctx, input) {
    const s = await readSheet(ctx.ev.id, ctx.actor);
    index(s);
    const by = new Map(s.participants.map((p) => [hide(p.email), p]));
    const rows: { email: string; from: Status; to: string }[] = [];
    const missing: string[] = [];
    const cancelled: string[] = [];
    let same = 0;
    for (const k of new Set(input.emails)) {
      const p = by.get(k);
      if (!p) missing.push(masked(k));
      else if (p.status === "cancelled") cancelled.push(masked(k));
      else if (p.status === input.status) same++;
      else rows.push({ email: k, from: p.status, to: input.status });
    }
    const warnings: string[] = [];
    if (missing.length) warnings.push(`신청하지 않은 이메일 ${missing.length}개는 건너뜁니다: ${missing.join(", ")}.`);
    if (cancelled.length) warnings.push(`신청을 취소한 ${cancelled.length}명은 건너뜁니다: ${cancelled.join(", ")}.`);
    const shown = rows.slice(0, 20).map((r) => masked(r.email)).join(", ") + (rows.length > 20 ? ` 외 ${rows.length - 20}명` : "");
    return {
      changes: rows.length ? [{ op: "status", target: `status:${input.status}`, summary: `${rows.length}명의 선발 상태를 ${LABEL[input.status]}(으)로 바꿉니다: ${shown}. 참가자는 /me/에서 봅니다.`, params: { rows } }] : [],
      warnings,
      info: { already: same, applicants: s.participants.length },
    };
  },
  async execute(ctx, c) {
    if (c.op !== "status") return unknownOp(c.op as never);
    const rows = (c.params.rows as { email: string }[]).map((x) => ({ ...x, email: reveal(x.email) }));
    const r = await writeSheet(ctx.ev.id, ctx.actor, { type: "status_put", changes: rows });
    return `${String(r.changed)} selection status(es) set`;
  },
};

// ── decisions_plan teams and staff (SPEC 10.3, 17 item 12) ─────────────────────────────────────

/** Emails as hide() gives them. */
export interface RosterDecisions {
  teams: { team: string; track: string; members: { email: string; role: "leader" | "member" }[] }[];
  staff: SheetStaff[];
}
export type RosterOp = "write_teams" | "write_staff";
const numeric = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** The teams and staff tabs after the decisions: a decided team replaces its row and takes its people from other teams. */
export async function rosterChanges(ctx: PlanCtx, d: RosterDecisions): Promise<Change<RosterOp>[]> {
  if (!d.teams.length && !d.staff.length) return [];
  const s = await readSheet(ctx.ev.id, ctx.actor);
  index(s);
  const out: Change<RosterOp>[] = [];
  if (d.staff.length) {
    const next = [...s.staff.map((x) => ({ ...x, email: hide(x.email) })).filter((x) => !d.staff.some((y) => y.email === x.email)), ...d.staff];
    const who = d.staff.map((x) => `${x.role} ${masked(x.email)}`).join(", ");
    out.push({ op: "write_staff", target: "staff", summary: `[높은 영향: 운영진 역할] 대회 시트의 staff 탭에 ${who}을(를) 씁니다.`, params: { expect: s.staff_hash, staff: next } });
  }
  if (d.teams.length) {
    const inn = new Set(s.participants.filter((p) => IN.has(p.status)).map((p) => hide(p.email)));
    const moved = new Set(d.teams.flatMap((t) => t.members.map((m) => m.email)));
    const outside = [...moved].filter((e) => !inn.has(e));
    if (outside.length) throw new UserError(`${outside.length} team member(s) are not participants on the event sheet (applied or accepted): ${outside.map(masked).join(", ")}. Fix the decision or their status first.`);
    const decided = new Set(d.teams.map((t) => t.team));
    const kept = s.teams.filter((t) => !decided.has(t.team)).map((t) => ({ ...t, members: t.members.map((m) => ({ ...m, email: hide(m.email) })).filter((m) => !moved.has(m.email)) }));
    const next = [...kept.filter((t) => t.members.length), ...d.teams.map((t) => ({ ...t, name: s.teams.find((x) => x.team === t.team)?.name ?? "" }))].sort((a, b) => numeric(a.team, b.team));
    const emptied = kept.filter((t) => !t.members.length).map((t) => t.team);
    out.push({
      op: "write_teams",
      target: "teams",
      summary: `대회 시트의 teams 탭에 팀 ${[...decided].join(", ")}을(를) 씁니다.${emptied.length ? ` 사람이 모두 옮겨 간 팀 ${emptied.join(", ")}은(는) 지웁니다.` : ""} GitHub 팀은 teams_plan으로 맞춥니다.`,
      params: { expect: s.teams_hash, teams: next },
    });
  }
  return out;
}

export async function writeRoster(ctx: PlanCtx, c: Change<RosterOp>) {
  const p = c.params as { expect: string; teams?: SheetTeam[]; staff?: SheetStaff[] };
  const body = c.op === "write_teams"
    ? { type: "teams_put", expect: p.expect, teams: p.teams!.map((t) => ({ ...t, members: t.members.map((m) => ({ ...m, email: reveal(m.email) })) })) }
    : { type: "staff_put", expect: p.expect, staff: p.staff!.map((x) => ({ ...x, email: reveal(x.email) })) };
  const r = await writeSheet(ctx.ev.id, ctx.actor, body);
  return c.op === "write_teams" ? `${String(r.teams)} team(s) in the sheet` : `${String(r.staff)} staff row(s) in the sheet`;
}
