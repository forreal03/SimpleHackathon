// Prize entities and their allocation (SPEC 7.4; design doc 6.4–6.7): the track prize tables become rank
// prizes, every prize ranks its own pool, ladders keep one team from taking two places of one ranking,
// prize_policy caps and separates awards, and anything staff must still decide holds the prize back.
import { addonEnabled } from "../addons/registry.js";
import type { ResolvedConfig } from "../config/schema.js";
import { teamRuleHolds } from "../runtime/divisions.js";
import { rankTeams } from "../runtime/ranking.js";
import type { Cond, TeamMember, TeamRef, TeamRule, TeamScore, TeamVotes } from "../runtime/types.js";

export type PrizeScope = "overall" | "sponsor" | "special" | { track: string; division: string | null };
export type PrizeMethod = "rank" | "vote" | "manual" | "formula";

/** A prize after normalization (design doc 6.4, 6.7): defaults filled in, track tables turned into prizes. */
export interface NPrize {
  id: string;
  name: string | null;
  scope: PrizeScope;
  place: number;
  count: number;
  method: PrizeMethod;
  formula: string | null;
  ladder: string | null;
  opt_in: boolean;
  requires_addon: string | null;
  eligible: { when: Cond; team_rule: TeamRule } | null;
  amount: number | null;
  /** True for a prize made from a track prize table (tracks.<id>.prizes). */
  from_table: boolean;
}

/** `*`, `<track>` or `<track>/<division>` (design doc 6.1). */
export function poolKey(scope: PrizeScope): string {
  if (typeof scope === "string") return "*";
  return scope.division ? `${scope.track}/${scope.division}` : scope.track;
}

/** Whether a team is in a pool key (a prize pool or a rank group key). */
export function inPool(key: string, team: TeamRef): boolean {
  if (key === "*" || key === "") return true;
  const [track, division] = key.split("/");
  return team.track === track && (division === undefined || team.division === division);
}

/** Tracks in display order: `order` ascending, then id; tracks without `order` last (design doc 8.3, D118). */
function trackOrder(resolved: ResolvedConfig): string[] {
  return Object.keys(resolved.tracks).sort((a, b) => {
    const oa = resolved.tracks[a]!.order;
    const ob = resolved.tracks[b]!.order;
    if (oa !== undefined && ob !== undefined && oa !== ob) return oa - ob;
    if (oa === undefined && ob !== undefined) return 1;
    if (oa !== undefined && ob === undefined) return -1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/** The prizes in allocation order: the track tables first (track order, table order), then `prizes` (design doc 6.7). */
export function normalizePrizes(resolved: ResolvedConfig, rankByDivision: boolean): NPrize[] {
  const out: NPrize[] = [];
  const row = (id: string, scope: PrizeScope, p: { place: number; teams: number; amount?: number | undefined; label?: string | undefined }): NPrize =>
    withLadder({ id, name: p.label ?? null, scope, place: p.place, count: p.teams, method: "rank", formula: null, ladder: null, opt_in: false, requires_addon: null, eligible: null, amount: p.amount ?? null, from_table: true }, undefined);
  for (const track of trackOrder(resolved)) {
    const t = resolved.tracks[track]!;
    if (Array.isArray(t.prizes)) {
      if (t.divisions.length > 0 && rankByDivision) {
        for (const d of t.divisions) t.prizes.forEach((p, n) => out.push(row(`${track}_${d}_p${n + 1}`, { track, division: d }, p)));
      } else t.prizes.forEach((p, n) => out.push(row(`${track}_p${n + 1}`, { track, division: null }, p)));
    } else {
      for (const [d, list] of Object.entries(t.prizes)) list.forEach((p, n) => out.push(row(`${track}_${d}_p${n + 1}`, { track, division: d }, p)));
    }
  }
  for (const p of resolved.prizes) {
    const scope: PrizeScope = typeof p.scope === "string" ? p.scope : { track: p.scope.track, division: p.scope.division ?? null };
    out.push(
      withLadder(
        {
          id: p.id,
          name: p.name ?? null,
          scope,
          place: p.place,
          count: p.count,
          method: p.method,
          formula: p.formula ?? null,
          ladder: null,
          opt_in: p.opt_in,
          requires_addon: p.requires_addon ?? null,
          eligible: p.eligible ? { when: p.eligible.when as Cond, team_rule: p.eligible.team_rule as TeamRule } : null,
          amount: p.amount ?? null,
          from_table: false,
        },
        p.ladder,
      ),
    );
  }
  return out;
}

/** The default ladder `<method>:<pool>` for plain rank and vote prizes of a track or the whole event (D79). */
function withLadder(p: NPrize, written: string | undefined): NPrize {
  if (written !== undefined) return { ...p, ladder: written };
  const plain = (p.method === "rank" || p.method === "vote") && p.scope !== "sponsor" && p.scope !== "special" && !p.opt_in && !p.eligible;
  return { ...p, ladder: plain ? `${p.method}:${poolKey(p.scope)}` : null };
}

// ── allocation ────────────────────────────────────────────────────────────────────────────────

export type SkipReason = "EXCLUDED" | "UNSCORED" | "CONSUMED" | "EXCLUSIVE" | "MAX_PER_TEAM" | "NO_VOTES";
export type PrizeStatus = "awarded" | "partial" | "vacant" | "pending_tie" | "pending_upstream" | "pending_manual" | "pending_votes" | "disabled";

export interface PrizeResult {
  id: string;
  name: string | null;
  scope: PrizeScope;
  place: number;
  count: number;
  method: PrizeMethod;
  amount: number | null;
  /** The ranking this prize used: `<pool>`, `vote:<pool>`, `formula:ladder:<id>` or `formula:prize:<id>`. */
  pool: string;
  ladder: string | null;
  status: PrizeStatus;
  blocked_by: string | null;
  awards: { team: string; place: number; shared: boolean }[];
  tie_expanded: boolean;
  skipped: { team: string; reason: SkipReason }[];
  filtered: { not_opted_in: number; not_eligible: number };
}

export interface Unresolved {
  pool: string;
  prize: string;
  place: number;
  rank: number;
  teams: string[];
  eligible: string[];
  slots: number;
}

export type PrizeDecision = { kind: "manual_award"; prize: string; teams: string[]; reason: string } | { kind: "vacate"; prize: string; reason: string };

export interface PrizeContext {
  /** Final-stage teams with their status (null = scored and ranked). */
  teams: readonly (TeamRef & { status: string | null })[];
  /** Scored teams with score and tie_break (tie_order columns already added). */
  scored: readonly TeamScore[];
  votes: TeamVotes | null;
  members: ReadonlyMap<string, TeamMember[] | null>;
  optIns: ReadonlyMap<string, readonly string[]>;
  /** exclude(prizes) decisions. */
  noPrizes: ReadonlySet<string>;
  decisions: readonly PrizeDecision[];
  unresolvedTie: "manual" | "share";
  /** Scores of the scored teams under a prize formula, or null when it cannot be computed. */
  formulaScores: (formula: string) => TeamScore[] | null;
}

export interface PrizeAllocation {
  prizes: PrizeResult[];
  unresolved: Unresolved[];
  blocking: { code: string; prize: string; message: string; teams?: string[] }[];
  warnings: { code: string; severity: "warning" | "info"; team?: string; prize?: string; message: string }[];
  stale: { decision: PrizeDecision; reason: string }[];
  applied: PrizeDecision[];
}

const PENDING: readonly PrizeStatus[] = ["pending_tie", "pending_upstream", "pending_manual", "pending_votes"];

interface Entry {
  id: string;
  rank: number;
}

/** Rank entries of a list sorted best first: equal `key` values share a rank (1, 2, 2, 4). */
function ranks<T extends { id: string }>(sorted: readonly T[], same: (a: T, b: T) => boolean): Entry[] {
  let rank = 0;
  return sorted.map((t, i) => {
    if (i === 0 || !same(sorted[i - 1]!, t)) rank = i + 1;
    return { id: t.id, rank };
  });
}

/** Allocates the prizes in order (design doc 6.6). */
export function allocatePrizes(resolved: ResolvedConfig, prizes: readonly NPrize[], ctx: PrizeContext): PrizeAllocation {
  const out: PrizeAllocation = { prizes: [], unresolved: [], blocking: [], warnings: [], stale: [], applied: [] };
  const policy = resolved.prize_policy;
  const held = new Map<string, string[]>();
  const U = new Set<string>();
  const ladderOf = new Map(prizes.map((p) => [p.id, p.ladder]));
  const statusOf = new Map(ctx.teams.map((t) => [t.id, t.status]));
  const rankings = new Map<string, Entry[]>();
  const membersWarned = new Set<string>();

  const poolMembers = (p: NPrize) => ctx.teams.filter((t) => inPool(poolKey(p.scope), t) && t.status !== "EXCLUDED" && t.status !== "GATE_FAILED" && t.status !== "NOT_SUBMITTED");
  const optedIn = (p: NPrize, team: string) => {
    const mine = ctx.optIns.get(team) ?? [];
    return mine.includes(p.id) || (p.ladder !== null && mine.some((id) => ladderOf.get(id) === p.ladder));
  };
  const eligible = (p: NPrize, team: string) => {
    if (!p.eligible) return true;
    const members = ctx.members.get(team) ?? null;
    if (!members || members.length === 0) {
      if (!membersWarned.has(team)) {
        membersWarned.add(team);
        out.warnings.push({ code: "MEMBERS_MISSING", severity: "warning", team, prize: p.id, message: `팀 ${team}의 팀원 정보가 없어 가산점·상 자격을 판정하지 않았습니다.` });
      }
      return false;
    }
    const individual = resolved.tracks[ctx.teams.find((t) => t.id === team)?.track ?? ""]?.unit === "individual";
    return teamRuleHolds(individual ? "all_members" : p.eligible.team_rule, p.eligible.when, members).ok;
  };
  const exclusiveWith = (a: string, b: string) => policy.exclusive.some((g) => g.includes(a) && g.includes(b));

  for (const p of prizes) {
    const pool = poolKey(p.scope);
    const result: PrizeResult = {
      id: p.id, name: p.name, scope: p.scope, place: p.place, count: p.count, method: p.method, amount: p.amount,
      pool: p.method === "vote" ? `vote:${pool}` : p.method === "formula" ? (p.ladder ? `formula:ladder:${p.ladder}` : `formula:prize:${p.id}`) : pool,
      ladder: p.ladder, status: "vacant", blocked_by: null, awards: [], tie_expanded: false, skipped: [], filtered: { not_opted_in: 0, not_eligible: 0 },
    };
    out.prizes.push(result);
    const members = poolMembers(p);

    // 1. switched off, or left empty by a decision.
    const addon = p.requires_addon ?? (p.method === "vote" ? "popular_vote" : null);
    if (addon && !addonEnabled(resolved, addon)) {
      result.status = "disabled";
      continue;
    }
    const vacate = ctx.decisions.find((d) => d.kind === "vacate" && d.prize === p.id);
    if (vacate) {
      if (policy.allow_vacant) {
        out.applied.push(vacate);
        out.warnings.push({ code: "PRIZE_VACANT", severity: "info", prize: p.id, message: `상 ${p.id}이(가) ${p.count}자리 비었습니다.` });
        continue;
      }
      out.stale.push({ decision: vacate, reason: "빈 상을 허용하지 않는 대회라 비우기 결정을 쓸 수 없습니다." });
    }

    // 7. manual prizes: the decision names the teams.
    if (p.method === "manual") {
      const d = ctx.decisions.find((x): x is Extract<PrizeDecision, { kind: "manual_award" }> => x.kind === "manual_award" && x.prize === p.id);
      const bad = d && d.teams.find((t) => !members.some((m) => m.id === t) || ctx.noPrizes.has(t) || (p.opt_in && !optedIn(p, t)) || !eligible(p, t));
      if (!d || bad !== undefined || d.teams.length > p.count) {
        if (d) out.stale.push({ decision: d, reason: d.teams.length > p.count ? `상 ${p.id}의 팀 수(${p.count})보다 많은 팀을 적었습니다.` : `팀 ${bad}은(는) 상 ${p.id}을(를) 받을 수 없습니다.` });
        result.status = "pending_manual";
        for (const m of members) U.add(m.id);
        out.blocking.push({ code: "MANUAL_PRIZE_PENDING", prize: p.id, message: `운영진이 지정하는 상 ${p.id}의 수상 팀이 아직 없습니다. results_plan으로 지정해야 공개할 수 있습니다.` });
        continue;
      }
      out.applied.push(d);
      for (const t of d.teams) {
        const has = held.get(t) ?? [];
        if ((policy.max_per_team !== null && has.length >= policy.max_per_team) || has.some((h) => exclusiveWith(h, p.id))) {
          out.warnings.push({ code: "MANUAL_POLICY_CONFLICT", severity: "warning", team: t, prize: p.id, message: `수동 지정 상 ${p.id}이(가) 상 정책(${policy.max_per_team !== null && has.length >= policy.max_per_team ? "max_per_team" : "exclusive"})과 맞지 않지만 기록대로 적용했습니다.` });
        }
        result.awards.push({ team: t, place: p.place, shared: false });
        held.set(t, [...has, p.id]);
      }
      result.status = result.awards.length === 0 ? "vacant" : result.awards.length < p.count ? "partial" : "awarded";
      continue;
    }

    // 2. an earlier prize staff still have to settle can change who is left for this one.
    const upstream = out.prizes.find(
      (q) => q !== result && PENDING.includes(q.status) && ((p.ladder !== null && q.ladder === p.ladder) || (members.some((m) => U.has(m.id)) && (policy.max_per_team !== null || exclusiveWith(q.id, p.id)))),
    );
    if (upstream) {
      result.status = "pending_upstream";
      result.blocked_by = upstream.id;
      for (const m of members) U.add(m.id);
      continue;
    }

    // 3. candidates in ranking order.
    let entries: Entry[];
    if (p.method === "vote") {
      if (!ctx.votes) {
        result.status = "pending_votes";
        for (const m of members) U.add(m.id);
        out.blocking.push({ code: "VOTES_MISSING", prize: p.id, message: `득표 자료가 없어 상 ${p.id}을(를) 정할 수 없습니다.` });
        continue;
      }
      const votes = ctx.votes;
      const count = (id: string) => (Object.hasOwn(votes, id) ? votes[id]! : 0);
      for (const m of members.filter((m) => count(m.id) <= 0).sort((a, b) => (a.id < b.id ? -1 : 1))) result.skipped.push({ team: m.id, reason: "NO_VOTES" });
      const voted = members.filter((m) => count(m.id) > 0).sort((a, b) => count(b.id) - count(a.id) || (a.id < b.id ? -1 : 1));
      entries = rankings.get(result.pool) ?? ranks(voted, (a, b) => count(a.id) === count(b.id));
    } else {
      for (const m of members.filter((m) => statusOf.get(m.id) === "UNSCORED").sort((a, b) => (a.id < b.id ? -1 : 1))) result.skipped.push({ team: m.id, reason: "UNSCORED" });
      const scored = ctx.scored.filter((s) => inPool(pool, s));
      if (p.method === "formula") {
        const cached = rankings.get(result.pool);
        if (cached) entries = cached;
        else {
          const scores = (p.formula ? ctx.formulaScores(p.formula) : null)?.filter((s) => inPool(pool, s)) ?? [];
          entries = ranks(scores.slice().sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)), (a, b) => a.score === b.score);
        }
      } else {
        entries = rankings.get(result.pool) ?? rankTeams(scored, []).map((t) => ({ id: t.id, rank: t.rank }));
      }
    }
    rankings.set(result.pool, entries);
    const candidates = entries.filter((e) => {
      if (p.opt_in && !optedIn(p, e.id)) {
        result.filtered.not_opted_in++;
        return false;
      }
      if (!eligible(p, e.id)) {
        result.filtered.not_eligible++;
        return false;
      }
      return true;
    });

    // 4–6. rank groups from the top: skip who cannot take it, then award or stop at a tie.
    let need = p.count;
    const byRank = new Map<number, string[]>();
    for (const c of candidates) byRank.set(c.rank, [...(byRank.get(c.rank) ?? []), c.id]);
    for (const [rank, group] of [...byRank.entries()].sort((a, b) => a[0] - b[0])) {
      if (need <= 0) break;
      const left = group.filter((team) => {
        const has = held.get(team) ?? [];
        const reason: SkipReason | null = ctx.noPrizes.has(team)
          ? "EXCLUDED"
          : p.ladder !== null && has.some((h) => ladderOf.get(h) === p.ladder)
            ? "CONSUMED"
            : has.some((h) => exclusiveWith(h, p.id))
              ? "EXCLUSIVE"
              : policy.max_per_team !== null && has.length >= policy.max_per_team
                ? "MAX_PER_TEAM"
                : null;
        if (reason) result.skipped.push({ team, reason });
        return reason === null;
      });
      if (left.length === 0) continue;
      if (left.length <= need) {
        for (const team of left) result.awards.push({ team, place: p.place, shared: false });
        need -= left.length;
        continue;
      }
      if (ctx.unresolvedTie === "share") {
        for (const team of left) result.awards.push({ team, place: p.place, shared: true });
        result.tie_expanded = true;
        need = 0;
        continue;
      }
      const tiedAll = entries.filter((e) => e.rank === rank).map((e) => e.id).sort();
      out.unresolved.push({ pool: result.pool, prize: p.id, place: p.place, rank, teams: tiedAll, eligible: left.slice().sort(), slots: need });
      result.status = "pending_tie";
      for (const team of left) U.add(team);
      out.blocking.push({
        code: "UNRESOLVED_TIE",
        prize: p.id,
        teams: tiedAll,
        message: `상 ${p.id}의 경계에 끝까지 같은 팀(${tiedAll.join(", ")})이 남은 자리 ${need}개보다 많습니다. 심사위원 협의 같은 결정(tie_order, 순위 묶음 ${result.pool})을 results_plan으로 기록해야 공개할 수 있습니다.`,
      });
      break;
    }
    for (const a of result.awards) held.set(a.team, [...(held.get(a.team) ?? []), p.id]);
    if (result.status === "pending_tie") continue;

    // 8. how full the prize is.
    result.status = result.awards.length === 0 ? "vacant" : result.awards.length < p.count ? "partial" : "awarded";
    if (result.status !== "awarded") {
      const empty = p.count - Math.min(p.count, result.awards.length);
      if (!policy.allow_vacant) out.blocking.push({ code: "PRIZE_UNFILLED", prize: p.id, message: `상 ${p.id}을(를) ${empty}자리 채우지 못했습니다. 빈 상을 허용하지 않는 대회라 공개할 수 없습니다.` });
      else out.warnings.push({ code: "PRIZE_VACANT", severity: "info", prize: p.id, message: `상 ${p.id}이(가) ${empty}자리 비었습니다.` });
    }
  }
  return out;
}
