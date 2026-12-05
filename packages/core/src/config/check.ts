// Validation rules V1–V24 (design doc 10.2). V13 (extends) is reported while loading, V9 by the server.
import { statSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { addonEnabled, findAddon, listAddons } from "../addons/registry.js";
import { buildEventJson, compileScoring, configHash, toCriteria } from "../build/event-json.js";
import { compileFormula } from "../formula/parse.js";
import { bonusStages, compilePlan, earlierStageVars, rubricCriteria } from "../results/compute.js";
import { normalizePrizes, poolKey, type NPrize } from "../results/prizes.js";
import { isName } from "../runtime/formula/ast.js";
import { BUILTIN_CONSENTS } from "../runtime/intake.js";
import { maxTotal, overrideApplies, scoringVariables } from "../runtime/scoring.js";
import type { Cond, TeamRule } from "../runtime/types.js";
import { roundHalfAway } from "../runtime/util.js";
import { displayPath, loadConfig, type AssetRef, type LoadOptions, type SourceFile } from "./load.js";
import { checkLockedKeys, type ConfigLayer } from "./locked.js";
import { KOREAN_ERRORS, formatPath, type CriterionConfig, type ResolvedConfig, type RubricCriterionConfig } from "./schema.js";

export type Severity = "error" | "warning" | "info";

/** One finding. `path` is a dotted config path ("scoring.formula"); `message` is Korean. */
export interface Diagnostic {
  /** Rule id, e.g. "V4". */
  id: string;
  /** Finer code inside the rule, when a caller needs to tell cases apart (e.g. "V010_FORMAT"). */
  code?: string;
  severity: Severity;
  path: string;
  message: string;
}

export interface CheckContext {
  /** Raw text of every file in the extends chain (V8 scans it for secrets, V12 for locked keys). */
  files: SourceFile[];
  /** Site images and where they were written (V22). Without it V22 is skipped. */
  assets?: AssetRef[];
  /** Stages locked when judging opened, with the stageFingerprint taken then (V20). Without it V20 is skipped. */
  locks?: StageLock[];
}

export interface StageLock {
  stage: string;
  fingerprint: string;
}

/** Runs every rule; any `error` means the config must not be built. */
export function checkConfig(resolved: ResolvedConfig, ctx: CheckContext): Diagnostic[] {
  return [
    ...checkSchedule(resolved),
    ...checkTeamRanges(resolved),
    ...checkCriteria(resolved),
    ...checkFormulas(resolved),
    ...checkStages(resolved),
    ...checkPrizeEntities(resolved),
    ...checkStageLocks(resolved, ctx.locks ?? []),
    ...checkPrizes(resolved),
    ...checkVoteWindows(resolved),
    ...checkPrivacy(resolved),
    ...checkSecrets(ctx.files),
    ...checkGithubIdentity(resolved),
    ...checkFields(resolved),
    ...checkLocked(resolved, ctx.files),
    ...checkAddons(resolved),
    ...checkReferences(resolved),
    ...checkDivisionRules(resolved),
    ...checkIdentifiers(resolved),
    ...checkImages(ctx.assets),
    ...checkPublic(resolved),
    ...(resolved.roster !== undefined ? [warning("ROSTER_DEPRECATED", "roster", ROSTER_DEPRECATED)] : []),
  ];
}

/** The MCP-only roster section of 0.3.0 (Q16): read with a warning in 0.4.0 and removed in 0.5.0 (SPEC 17, 18.2). */
const ROSTER_DEPRECATED =
  "roster는 0.4.0까지만 읽고 0.5.0에서 지웁니다. 대회 시트(백엔드)에 묶인 대회는 시트의 participants·teams 탭을 쓰고 이 칸을 무시하므로 지워도 됩니다. 묶이지 않은 대회는 event_init_plan으로 시트를 만들고 명단을 옮긴 뒤 지우세요(CHANGELOG 0.4.0의 수동 조치).";

/** What checkFile found: the merged config (null when loading failed), the files read, and every diagnostic. */
export interface CheckedFile {
  config: ResolvedConfig | null;
  files: SourceFile[];
  diagnostics: Diagnostic[];
}

/** loadConfig, then checkConfig on what it merged: the load diagnostics come first. */
export function checkFile(file: string, options: LoadOptions = {}): CheckedFile {
  const loaded = loadConfig(file, options);
  if (!loaded.config) return loaded;
  return { ...loaded, diagnostics: [...loaded.diagnostics, ...checkConfig(loaded.config, { files: loaded.files, assets: loaded.assets ?? [] })] };
}

const error = (id: string, path: string, message: string): Diagnostic => ({ id, severity: "error", path, message });
const warning = (id: string, path: string, message: string): Diagnostic => ({ id, severity: "warning", path, message });
const info = (id: string, path: string, message: string): Diagnostic => ({ id, severity: "info", path, message });

// ── V1: times ────────────────────────────────────────────────────────────────────────────────

/** ISO date-time with seconds optional and a UTC offset (or Z). */
const STAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

interface Stamp {
  path: string;
  value: string;
  time: number;
}

/** A time with an offset as milliseconds, or null. A day the month does not have (04-31) is refused, not rolled over. */
function timeOf(value: string): number | null {
  const m = STAMP_RE.exec(value);
  if (!m) return null;
  const [year, month, day] = [m[1], m[2], m[3]].map(Number) as [number, number, number];
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  if (day > (month === 2 && leap ? 29 : DAYS_IN_MONTH[month - 1] ?? 31)) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

/** One step of a schedule chain: its times, and whether it must come strictly after the step before. */
interface Step {
  at: (Stamp | undefined)[];
  strict: boolean;
}

const step = (strict: boolean, ...at: (Stamp | undefined)[]): Step => ({ at, strict });

/**
 * V1: every time exists and has an offset, and recruit open < recruit close ≤ sessions ≤ main start
 * < submit deadline ≤ the track's vote window ≤ score_until. A track's own submit_deadline replaces
 * the main one for that track. A missing time does not stop the comparisons through it: each time
 * is compared with the times of the nearest earlier step that has one, strictly when any link
 * between them is strict. A track without a vote window just skips it.
 */
function checkSchedule(c: ResolvedConfig): Diagnostic[] {
  const out: Diagnostic[] = [];
  const read = (path: string, value: string | undefined): Stamp | undefined => {
    if (value === undefined) return undefined;
    const time = timeOf(value);
    if (time === null) {
      const problem = STAMP_RE.test(value) ? "없는 날짜나 시각입니다" : '시각은 "2027-04-04T10:00:00+09:00"처럼 날짜, 시각, UTC 오프셋을 함께 적어야 합니다';
      out.push(error("V1", path, `${problem}: ${value}`));
      return undefined;
    }
    return { path, value, time };
  };
  const compared = new Set<string>();
  const order = (a: Stamp, b: Stamp, strict: boolean): void => {
    if (compared.has(`${a.path}>${b.path}`)) return;
    compared.add(`${a.path}>${b.path}`);
    if (strict ? a.time < b.time : a.time <= b.time) return;
    out.push(error("V1", b.path, `${b.path}(${b.value})는 ${a.path}(${a.value})보다 ${strict ? "늦어야 합니다" : "앞설 수 없습니다"}.`));
  };
  const chain = (steps: readonly Step[]): void => {
    let before: Stamp[] = [];
    let strict = false;
    for (const { at, strict: link } of steps) {
      strict = strict || link;
      const present = at.filter((x): x is Stamp => x !== undefined);
      if (present.length === 0) continue;
      for (const a of before) for (const b of present) order(a, b, strict);
      before = present;
      strict = false;
    }
  };

  const s = c.schedule;
  const open = read("schedule.recruit.open", s.recruit?.open);
  const close = read("schedule.recruit.close", s.recruit?.close);
  const sessions = s.sessions.map((x, i) => read(`schedule.sessions[${i}].at`, x.at));
  const start = read("schedule.main.start", s.main?.start);
  read("schedule.main.end", s.main?.end);
  const deadline = read("schedule.main.submit_deadline", s.main?.submit_deadline);
  const scoreUntil = read("schedule.score_until", s.score_until);
  if (s.results_at !== "off") read("schedule.results_at", s.results_at);

  const head = [step(false, open), step(true, close), step(false, ...sessions), step(false, start)];
  chain([...head, step(true, deadline), step(false, scoreUntil)]);
  for (const [id, t] of Object.entries(c.tracks)) {
    const own = read(`tracks.${id}.submit_deadline`, t.submit_deadline);
    const vote = t.vote ? [step(false, read(`tracks.${id}.vote.from`, t.vote.from)), step(true, read(`tracks.${id}.vote.until`, t.vote.until))] : [];
    chain([...head, step(true, own ?? deadline), ...vote, step(false, scoreUntil)]);
  }
  return out;
}

// ── V2, V5, V6: tracks ───────────────────────────────────────────────────────────────────────

/** "01-10" → [1, 10], "07" → [7, 7]. */
function parseRange(text: string): [number, number] {
  const [lo = NaN, hi = lo] = text.split("-").map((part) => Number(part.trim()));
  return [lo, hi];
}

/** Distinct team numbers of a track's ranges (ranges written backwards count for nothing). */
function teamCount(teams: readonly string[]): number {
  const ranges = teams.map(parseRange).filter(([lo, hi]) => lo <= hi).sort((a, b) => a[0] - b[0]);
  let count = 0;
  let covered = -Infinity;
  for (const [lo, hi] of ranges) {
    if (hi > covered) count += hi - Math.max(lo, covered + 1) + 1;
    covered = Math.max(covered, hi);
  }
  return count;
}

/** V2: team number ranges of different tracks do not overlap. */
function checkTeamRanges(c: ResolvedConfig): Diagnostic[] {
  const out: Diagnostic[] = [];
  const ranges: { track: string; path: string; text: string; lo: number; hi: number }[] = [];
  for (const [track, t] of Object.entries(c.tracks)) {
    t.teams.forEach((text, i) => {
      const [lo, hi] = parseRange(text);
      const path = `tracks.${track}.teams[${i}]`;
      if (lo > hi) out.push(error("V2", path, `팀 번호 범위 "${text}"는 작은 번호를 앞에 적어야 합니다.`));
      else ranges.push({ track, path, text, lo, hi });
    });
  }
  ranges.forEach((b, j) => {
    for (const a of ranges.slice(0, j)) {
      if (a.track !== b.track && a.lo <= b.hi && b.lo <= a.hi) {
        out.push(error("V2", b.path, `트랙 ${b.track}의 팀 번호 "${b.text}"가 트랙 ${a.track}의 "${a.text}"와 겹칩니다. 한 팀은 한 트랙에만 있어야 합니다.`));
      }
    }
  });
  return out;
}

/** V5: per rank group, the prize table gives no more prizes than the group has teams. */
function checkPrizes(c: ResolvedConfig): Diagnostic[] {
  const out: Diagnostic[] = [];
  const rankByDivision = c.scoring.rank_groups.includes("division");
  for (const [id, t] of Object.entries(c.tracks)) {
    const path = `tracks.${id}.prizes`;
    const byDivision = rankByDivision && t.divisions.length > 0;
    const table = t.prizes;
    if (!Array.isArray(table) && !byDivision) {
      out.push(error("V5", path, "부문별 상금표는 트랙에 부문이 있고 scoring.rank_groups에 division이 있을 때만 쓸 수 있습니다."));
      continue;
    }
    const teams = teamCount(t.teams);
    if (teams === 0) continue;
    const size = (rows: readonly { teams: number }[]) => rows.reduce((n, row) => n + row.teams, 0);
    const groups = byDivision ? t.divisions : [null];
    const prized = groups.reduce((n, d) => n + size(Array.isArray(table) ? table : d !== null && Object.hasOwn(table, d) ? table[d]! : []), 0);
    if (prized <= teams) continue;
    if (byDivision) {
      out.push(warning("V5", path, `트랙 ${id}의 부문별 상금표를 모두 합하면 ${prized}팀에게 상을 주는데 이 트랙의 팀은 ${teams}팀입니다. 부문마다 팀이 몇인지 확인하세요.`));
    } else {
      out.push(error("V5", path, `트랙 ${id}의 상금표는 ${prized}팀에게 상을 주는데 이 트랙의 팀은 ${teams}팀입니다.`));
    }
  }
  return out;
}

/** V6 (popular_vote on): vote windows do not overlap and open in track `order`. */
function checkVoteWindows(c: ResolvedConfig): Diagnostic[] {
  if (!addonEnabled(c, "popular_vote")) return [];
  const windows = Object.entries(c.tracks)
    .map(([id, t], index) => ({ id, index, order: t.order ?? Infinity, from: t.vote && timeOf(t.vote.from), until: t.vote && timeOf(t.vote.until) }))
    .filter((w): w is typeof w & { from: number; until: number } => typeof w.from === "number" && typeof w.until === "number")
    .sort((a, b) => a.order - b.order || a.index - b.index);
  const out: Diagnostic[] = [];
  windows.forEach((cur, i) => {
    const prev = windows[i - 1];
    if (!prev || cur.from >= prev.until) return;
    const overlap = prev.from < cur.until;
    out.push(
      error(
        "V6",
        `tracks.${cur.id}.vote`,
        overlap
          ? `트랙 ${cur.id}의 투표 창이 트랙 ${prev.id}의 투표 창과 겹칩니다.`
          : `트랙 ${cur.id}의 투표 창이 order가 앞선 트랙 ${prev.id}보다 먼저 열립니다. 투표 창은 order 순서대로 둡니다.`,
      ),
    );
  });
  return out;
}

// ── V3, V4: scoring ──────────────────────────────────────────────────────────────────────────

/** A criterion key is read in formulas as crit.<key>, so it must be one NAME part of at most 32 characters (design doc 2.2, V3). */
const isCriterionKey = (key: string) => key.length <= 32 && isName(key) && !key.includes(".");

/** V3: unique keys, max > 0, weight > 0, every leaf has max; reports max_total as info. */
function checkCriteria(c: ResolvedConfig): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const [id, rubric] of Object.entries(c.scoring.rubrics ?? {})) checkRubric(id, rubric, out);
  checkTree(c.scoring.criteria, "scoring.criteria", out);
  c.scoring.overrides.forEach((o, i) => {
    if (o.criteria) checkTree(o.criteria, `scoring.overrides[${i}].criteria`, out);
  });
  return out;
}

type Rubric = NonNullable<ResolvedConfig["scoring"]["rubrics"]>[string];

/** V3 on a rubric of the staged form: the shorthand rules with the scale's max for leaves, and gates only at the top. */
function checkRubric(id: string, rubric: Rubric, out: Diagnostic[]): void {
  const at = `scoring.rubrics.${id}.criteria`;
  const asShorthand = (list: readonly RubricCriterionConfig[], path: string, top: boolean): CriterionConfig[] =>
    list.map((node, i) => {
      const here = `${path}[${i}]`;
      if (node.type === "gate" && (!top || (node.children?.length ?? 0) > 0)) {
        out.push(error("V3", `${here}.type`, `게이트 "${node.key}"는 루브릭의 맨 위에 하위 기준 없이 둡니다.`));
      }
      const children = node.children && node.children.length > 0 ? asShorthand(node.children, `${here}.children`, false) : undefined;
      const max = node.type === "gate" ? 1 : (node.max ?? rubric.scale.max);
      if (max !== undefined && node.min !== undefined && node.min >= max) out.push(error("V3", `${here}.min`, `기준 "${node.key}"의 min은 max보다 작아야 합니다.`));
      return { key: node.key, name: node.name, ...(node.weight !== undefined ? { weight: node.weight } : {}), ...(children ? { children } : max !== undefined ? { max } : {}) };
    });
  if (rubric.scale.max !== undefined && rubric.scale.min >= rubric.scale.max) out.push(error("V3", `scoring.rubrics.${id}.scale.min`, "척도의 min은 max보다 작아야 합니다."));
  const tree = asShorthand(rubric.criteria, at, true);
  if (rubric.criteria.every((c) => c.type === "gate")) {
    out.push({ id: "V3", severity: "info", path: at, message: "이 루브릭에는 게이트만 있어 통과 여부만 정합니다." });
    return;
  }
  checkTree(tree, at, out, maxTotal(rubricCriteria(rubric).criteria));
}

function checkTree(criteria: readonly CriterionConfig[], path: string, out: Diagnostic[], total?: number): void {
  const before = out.length;
  const seen = new Set<string>();
  const walk = (list: readonly CriterionConfig[], at: string): void => {
    list.forEach((node, i) => {
      const here = `${at}[${i}]`;
      if (!isCriterionKey(node.key)) {
        out.push(
          error(
            "V3",
            `${here}.key`,
            `기준 key "${node.key}"는 쓸 수 없습니다. 영문 소문자나 _로 시작해 영문 소문자, 숫자, _로 32자까지 적어 주세요. and·or·not, constructor·prototype, __로 시작하는 이름은 쓸 수 없습니다. 수식에서 crit.${node.key}로 읽습니다.`,
          ),
        );
      }
      if (seen.has(node.key)) out.push(error("V3", `${here}.key`, `기준 key "${node.key}"가 겹칩니다. key는 기준 트리 전체에서 하나여야 합니다.`));
      seen.add(node.key);
      if (node.weight !== undefined && !(node.weight > 0)) out.push(error("V3", `${here}.weight`, `기준 "${node.key}"의 weight는 0보다 커야 합니다.`));
      const leaf = !node.children || node.children.length === 0;
      if (leaf && node.max === undefined) out.push(error("V3", `${here}.max`, `기준 "${node.key}"에는 만점(max)이 있어야 합니다.`));
      if (node.max !== undefined && !(node.max > 0)) out.push(error("V3", `${here}.max`, `기준 "${node.key}"의 max는 0보다 커야 합니다.`));
      if (!leaf) walk(node.children!, `${here}.children`);
    });
  };
  walk(criteria, path);
  if (out.length === before) {
    out.push({ id: "V3", severity: "info", path, message: `심사 총점의 만점(max_total)은 ${roundHalfAway(total ?? maxTotal(toCriteria(criteria)), 6)}점입니다.` });
  }
}

/** A scoring field as one team sees it, with the config path it came from. */
interface Sourced<T> {
  value: T;
  path: string;
}

/**
 * V4: the formula and tie_break compile with the variables the team has (design doc 3.3), for every
 * track × division a team can be in, so overrides are checked exactly where they apply. Popular-vote
 * variables, and a popular component, need the popular_vote add-on. Formulas no team reaches (one
 * shadowed by overrides everywhere, or one in an override that matches no track × division) still
 * go into event.json, so they are checked the way build compiles them (compileScoring).
 */
function checkFormulas(c: ResolvedConfig): Diagnostic[] {
  if (c.scoring.stages || c.scoring.rubrics) return checkStagedFormulas(c);
  const popular = addonEnabled(c, "popular_vote");
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  const checked = new Set<string>();
  const report = (path: string, message: string) => {
    if (seen.has(`${path}\n${message}`)) return;
    seen.add(`${path}\n${message}`);
    out.push(error("V4", path, message));
  };
  for (const place of teamPlaces(c)) {
    const s = scoringAt(c, place.track, place.division);
    const where = s.overridden ? ` (${place.label}에 적용될 때)` : "";
    const vars = scoringVariables(toCriteria(s.criteria.value), popular);
    const compile = (source: string, path: string) => {
      checked.add(path);
      const result = compileFormula(source, vars);
      if (!result.ok) for (const e of result.errors) report(path, `${e.message}${where}`);
    };
    if (s.formula.value !== null) compile(s.formula.value, s.formula.path);
    s.tieBreak.value.forEach((source, i) => compile(source, `${s.tieBreak.path}[${i}]`));
    if (!popular && s.formula.value === null && s.components.value.popular) {
      report(`${s.components.path}.popular`, `popular component는 인기투표 add-on(popular_vote)이 켜져 있을 때만 쓸 수 있습니다.${where}`);
    }
  }
  // A formula checked above with a team's variables also compiles with build's wider set.
  for (const e of compileScoring(c).errors) if (!checked.has(e.path)) report(e.path, e.message);
  return out;
}

/** V4 for the staged form: everything compilePlan compiles; a missing rubric and a later stage's variables are V17's. */
function checkStagedFormulas(c: ResolvedConfig): Diagnostic[] {
  if (!c.scoring.stages || !c.scoring.rubrics) return [];
  const ids = c.scoring.stages.map((s) => s.id);
  const later = (message: string) => ids.some((id) => message.includes(`${id}.`));
  return compilePlan(c)
    .errors.filter((e) => !e.path.endsWith(".rubric") && e.path !== "scoring.final.stage" && !later(e.message))
    .map((e) => error("V4", e.path, e.message));
}

/** Formula sources of the staged form with their paths, and the index of the stage they are computed in (the last). */
function finalFormulas(c: ResolvedConfig): { path: string; source: string }[] {
  const s = c.scoring;
  const out: { path: string; source: string }[] = [];
  if (s.final?.formula) out.push({ path: "scoring.final.formula", source: s.final.formula });
  else if (s.formula) out.push({ path: "scoring.formula", source: s.formula });
  (s.final?.tie_break ?? s.tie_break).forEach((t, i) => out.push({ path: `scoring.${s.final?.tie_break ? "final." : ""}tie_break[${i}]`, source: t }));
  s.final?.overrides.forEach((o, i) => {
    if (o.formula) out.push({ path: `scoring.final.overrides[${i}].formula`, source: o.formula });
    o.tie_break?.forEach((t, k) => out.push({ path: `scoring.final.overrides[${i}].tie_break[${k}]`, source: t }));
  });
  return out;
}

/**
 * V17 (SPEC 6.4): stages point at rubrics that exist, ids are unique, `final.stage` is the last stage,
 * formulas read only earlier stages, bonuses name a stage; warnings for a gate rule without gates,
 * advancement from a gate-only stage, advancement on the last stage, and a min_score above what a team can reach.
 */
function checkStages(c: ResolvedConfig): Diagnostic[] {
  const s = c.scoring;
  if (!s.stages || !s.rubrics) return [];
  const out: Diagnostic[] = [];
  const rubrics = s.rubrics;
  const ids = s.stages.map((st) => st.id);
  const last = ids[ids.length - 1]!;
  const has = (r: string) => Object.hasOwn(rubrics, r);
  s.stages.forEach((st, i) => {
    const at = `scoring.stages[${i}]`;
    if (ids.indexOf(st.id) !== i) out.push(error("V17", `${at}.id`, `단계 id "${st.id}"가 겹칩니다.`));
    const used = [st.rubric, ...st.overrides.map((o) => o.rubric).filter((r): r is string => r !== undefined)];
    if (!has(st.rubric)) out.push(error("V17", `${at}.rubric`, `루브릭 "${st.rubric}"가 scoring.rubrics에 없습니다.`));
    st.overrides.forEach((o, k) => {
      if (o.rubric !== undefined && !has(o.rubric)) out.push(error("V17", `${at}.overrides[${k}].rubric`, `루브릭 "${o.rubric}"가 scoring.rubrics에 없습니다.`));
    });
    const known = used.filter(has).map((r) => rubricCriteria(rubrics[r]!));
    const anyGate = known.some((k) => k.gates.length > 0);
    const onlyGates = known.length > 0 && known.every((k) => k.criteria.length === 0);
    if (st.gate_rule !== undefined && !anyGate) out.push({ id: "V17", severity: "warning", path: `${at}.gate_rule`, message: "이 단계의 루브릭에 게이트가 없어 gate_rule이 쓰이지 않습니다." });
    if (st.advance && onlyGates) out.push({ id: "V17", severity: "warning", path: `${at}.advance`, message: "게이트만 있는 단계는 점수가 없어 진출 규칙이 쓰이지 않습니다. 게이트를 통과한 팀이 모두 진출합니다." });
    if (st.advance && st.id === last) out.push({ id: "V17", severity: "warning", path: `${at}.advance`, message: "마지막 단계의 진출 규칙은 쓰이지 않습니다." });
    if (st.advance?.min_score !== undefined && known.length > 0) {
      const bonus = Object.entries(bonusStages(c)).filter(([, stage]) => stage === st.id).reduce((a, [id]) => a + Math.max(0, c.bonuses[id]!.points), 0);
      const reach = Math.max(...known.map((k) => maxTotal(k.criteria))) + bonus;
      if (st.advance.min_score > reach) out.push({ id: "V17", severity: "warning", path: `${at}.advance.min_score`, message: `min_score ${st.advance.min_score}가 이 단계에서 받을 수 있는 최고점 ${roundHalfAway(reach, 6)}보다 커서 아무도 진출하지 못합니다.` });
    }
  });
  if (s.final?.stage !== undefined && s.final.stage !== last) out.push(error("V17", "scoring.final.stage", `scoring.final.stage는 마지막 단계(${last})여야 합니다.`));
  // A final formula may read the stages before the last; the last stage's own values are judge, crit.* and bonus.
  const allowed = new Set(earlierStageVars(c, s.stages.map((st) => ({ id: st.id, criteria: has(st.rubric) ? rubricCriteria(rubrics[st.rubric]!).criteria : [] })), ids.length));
  const own = new Set(earlierStageVars(c, [{ id: last, criteria: has(s.stages.at(-1)!.rubric) ? rubricCriteria(rubrics[s.stages.at(-1)!.rubric]!).criteria : [] }], 1));
  for (const { path, source } of finalFormulas(c)) {
    for (const m of source.matchAll(/\b([a-z_][a-z0-9_]*)\.(judge|judges|max_total|bonus|crit\.[a-z0-9_]+|critmax\.[a-z0-9_]+)\b/g)) {
      const name = m[0];
      if (!ids.includes(m[1]!)) continue;
      if (own.has(name)) out.push(error("V17", path, `${name}는 이 식이 계산되는 마지막 단계의 값입니다. 마지막 단계의 값은 judge, crit.<key>, bonus로 읽습니다.`));
      else if (!allowed.has(name)) out.push(error("V17", path, `${name}는 그 단계에 없는 값입니다.`));
    }
  }
  const stageOf = bonusStages(c);
  for (const [id, b] of Object.entries(c.bonuses)) {
    if (b.stage !== undefined && !ids.includes(b.stage)) out.push(error("V17", `bonuses.${id}.stage`, `단계 "${b.stage}"가 scoring.stages에 없습니다.`));
    else if (stageOf[id] === null) out.push(error("V17", `bonuses.${id}.stage`, "단계가 여럿이면 가산점에 stage를 적어야 합니다."));
  }
  return out;
}

/**
 * V19 (SPEC 6.4): prizes point at tracks and divisions that exist, their add-ons are on, exclusive groups name
 * prizes, ladders hold prizes of one kind; warnings for a ladder whose place goes down, track tables next to
 * `prizes`, and same-kind prizes of different places outside a ladder (PRIZE_LADDER_HINT, Q15 ⑤).
 * V4 compiles formula prizes; V18 warns when one ranking mixes tracks whose rubrics have different full marks.
 */
function checkPrizeEntities(c: ResolvedConfig): Diagnostic[] {
  const out: Diagnostic[] = [];
  const plan = compilePlan(c).plan;
  const last = plan?.stages.at(-1);
  const prizes = normalizePrizes(c, (last?.scoring.rankGroups ?? c.scoring.rank_groups).includes("division"));
  const ids = new Set<string>();
  const at = (p: NPrize) => `prizes[${c.prizes.findIndex((x) => x.id === p.id)}]`;
  const entities = prizes.filter((p) => !p.from_table);
  for (const p of prizes) {
    if (ids.has(p.id)) out.push(error("V19", p.from_table ? "tracks" : `${at(p)}.id`, `상 id "${p.id}"가 겹칩니다. 트랙 상금표의 상은 <트랙>_p<n>, <트랙>_<부문>_p<n> id를 씁니다.`));
    ids.add(p.id);
  }
  for (const p of entities) {
    const here = at(p);
    if (typeof p.scope !== "string") {
      const track = Object.hasOwn(c.tracks, p.scope.track) ? c.tracks[p.scope.track] : undefined;
      if (!track) out.push(error("V19", `${here}.scope.track`, `상 ${p.id}의 트랙 "${p.scope.track}"이 tracks에 없습니다.`));
      else if (p.scope.division !== null && !track.divisions.includes(p.scope.division)) out.push(error("V19", `${here}.scope.division`, `상 ${p.id}의 부문 "${p.scope.division}"은 트랙 ${p.scope.track}에서 열리지 않습니다.`));
    }
    const addon = p.requires_addon ?? (p.method === "vote" ? "popular_vote" : null);
    if (addon && !findAddon(addon)) out.push(error("V19", `${here}.requires_addon`, `상 ${p.id}이 필요로 하는 add-on "${addon}"이 없습니다.`));
    else if (addon && !addonEnabled(c, addon)) out.push(error("V19", `${here}${p.requires_addon ? ".requires_addon" : ".method"}`, `상 ${p.id}에는 add-on ${addon}이 켜져 있어야 합니다.`));
    if (p.method === "formula" && !p.formula) out.push(error("V19", `${here}.formula`, `식으로 주는 상 ${p.id}에는 formula가 있어야 합니다.`));
    if (p.method !== "formula" && p.formula) out.push(warning("V19", `${here}.formula`, `상 ${p.id}은 method가 formula가 아니라 formula가 쓰이지 않습니다.`));
    if (p.method === "manual" && c.prizes.find((x) => x.id === p.id)?.ladder !== undefined) out.push(error("V19", `${here}.ladder`, `운영진이 지정하는 상(manual) ${p.id}은 사다리를 쓸 수 없습니다.`));
    if (p.method === "formula" && p.formula && last) {
      const result = compileFormula(p.formula, last.variables);
      if (!result.ok) for (const e of result.errors) out.push(error("V4", `${here}.formula`, e.message));
    }
  }
  c.prize_policy.exclusive.forEach((group, i) =>
    group.forEach((id, k) => {
      if (!ids.has(id)) out.push(error("V19", `prize_policy.exclusive[${i}][${k}]`, `배타 묶음의 상 "${id}"가 없습니다.`));
    }),
  );
  // Ladders: one kind of prize per ladder, places not going down.
  const kind = (p: NPrize) => JSON.stringify([p.method, poolKey(p.scope), p.opt_in, p.eligible, p.method === "formula" ? p.formula : null]);
  const ladders = new Map<string, NPrize[]>();
  for (const p of prizes) if (p.ladder !== null && p.method !== "manual") ladders.set(p.ladder, [...(ladders.get(p.ladder) ?? []), p]);
  for (const [ladder, list] of ladders) {
    if (new Set(list.map(kind)).size > 1) out.push(error("V19", `${at(list.find((p) => !p.from_table) ?? list[0]!)}.ladder`, `사다리 ${ladder}의 상은 방식·범위·opt-in·자격·식이 같아야 합니다: ${list.map((p) => p.id).join(", ")}`));
    list.forEach((p, i) => {
      if (i > 0 && p.place < list[i - 1]!.place) out.push(warning("V19", p.from_table ? "tracks" : `${at(p)}.place`, `사다리 ${ladder}에서 상 ${p.id}의 등수(${p.place})가 앞 상 ${list[i - 1]!.id}(${list[i - 1]!.place})보다 작습니다. 사다리는 적은 순서대로 배분합니다.`));
    });
  }
  if (entities.length > 0 && prizes.some((p) => p.from_table)) {
    out.push(warning("V19", "prizes", "트랙 상금표(tracks.<id>.prizes)와 prizes를 함께 썼습니다. 트랙 상금표의 상이 먼저 배분됩니다."));
  }
  const loose = entities.filter((p) => p.ladder === null && p.method !== "manual");
  const hinted = new Set<string>();
  for (const p of loose) {
    const same = loose.filter((q) => kind(q) === kind(p));
    if (hinted.has(kind(p)) || new Set(same.map((q) => q.place)).size < 2) continue;
    hinted.add(kind(p));
    out.push({
      id: "V19",
      code: "PRIZE_LADDER_HINT",
      severity: "warning",
      path: `${at(same[0]!)}.ladder`,
      message: `상 ${same.map((q) => q.id).join(", ")}은 방식·범위·지원·자격이 같고 등수만 달라 한 순위를 나눈 상으로 보입니다. 한 팀이 둘 다 받지 않게 하려면 ladder에 같은 이름을 적어 주세요.`,
    });
  }
  // V18: a ranking over tracks whose rubrics have different full marks needs a common scale.
  if (last) {
    const totals = new Map<string, number>();
    for (const [track, t] of Object.entries(c.tracks)) {
      for (const division of t.divisions.length === 0 ? [null] : t.divisions) {
        let criteria = last.scoring.criteria;
        for (const o of last.scoring.overrides) if (o.criteria && overrideApplies(o.when, track, division)) criteria = o.criteria;
        totals.set(`${track}/${division ?? ""}`, roundHalfAway(maxTotal(criteria), 6));
      }
    }
    for (const p of prizes) {
      if (p.method !== "rank" && !(p.method === "formula" && p.formula)) continue;
      const pool = poolKey(p.scope);
      const covered = [...totals.entries()].filter(([k]) => pool === "*" || k.startsWith(`${pool.split("/")[0]}/`) && (!pool.includes("/") || k === `${pool}`));
      if (new Set(covered.map(([, v]) => v)).size < 2) continue;
      const formula = p.method === "formula" ? p.formula : (last.scoring.formula?.source ?? null);
      if (formula && /\bmax_total\b/.test(formula)) continue;
      out.push(warning("V18", p.from_table ? "tracks" : `${at(p)}.scope`, `상 ${p.id}은 만점이 다른 루브릭(${[...new Set(covered.map(([, v]) => v))].join("점, ")}점)의 팀을 함께 순위 매기는데 공통 척도가 없습니다. 최종 식에 judge / max_total * 100 같은 공통 척도를 쓰세요.`));
    }
  }
  return out;
}

/** What V20 compares (SPEC 7.2 "잠금"): a stage's rubrics, weights, scale, aggregation and, for the last stage, the final formula. */
export function stageFingerprint(c: ResolvedConfig, stage: string): string | null {
  const s = c.scoring;
  if (!s.stages || !s.rubrics) {
    if (stage !== "main") return null;
    return configHash({ criteria: s.criteria, input_step: s.input_step, judge_aggregate: s.judge_aggregate, components: s.components, formula: s.formula, overrides: s.overrides });
  }
  const st = s.stages.find((x) => x.id === stage);
  if (!st) return null;
  const used = [st.rubric, ...st.overrides.map((o) => o.rubric)].filter((r): r is string => r !== undefined).sort();
  const isLast = s.stages.at(-1)!.id === stage;
  return configHash({
    rubrics: Object.fromEntries(used.map((r) => [r, s.rubrics![r] ?? null])),
    stage: { ...st, name: null },
    final: isLast ? { formula: s.final?.formula !== undefined ? s.final.formula : s.formula, overrides: s.final?.overrides ?? [] } : null,
  });
}

/** V20: a locked stage's rubric, weights and formula did not change since it locked (JDG-6). */
function checkStageLocks(c: ResolvedConfig, locks: readonly StageLock[]): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const lock of locks) {
    const now = stageFingerprint(c, lock.stage);
    if (now === lock.fingerprint) continue;
    out.push(
      error(
        "V20",
        now === null ? "scoring.stages" : `scoring.stages.${lock.stage}`,
        now === null
          ? `심사가 시작되어 잠긴 단계 "${lock.stage}"가 설정에서 사라졌습니다. 잠금을 풀려면 사유를 적고 잠금 해제 절차를 밟아 주세요.`
          : `심사가 시작되어 잠긴 단계 "${lock.stage}"의 루브릭·가중치·식이 바뀌었습니다. 바꾸려면 사유를 적고 잠금 해제 절차를 밟아 주세요.`,
      ),
    );
  }
  return out;
}

interface TeamPlace {
  track: string | null;
  division: string | null;
  label: string;
}

/** Every track × division a team can have; one place without a track when there are no tracks. */
function teamPlaces(c: ResolvedConfig): TeamPlace[] {
  const tracks = Object.entries(c.tracks);
  if (tracks.length === 0) return [{ track: null, division: null, label: "" }];
  return tracks.flatMap(([id, t]): TeamPlace[] =>
    t.divisions.length === 0 ? [{ track: id, division: null, label: `트랙 ${id}` }] : t.divisions.map((d) => ({ track: id, division: d, label: `트랙 ${id} · 부문 ${d}` })),
  );
}

/** The scoring fields V4 needs, after the overrides that match a team in `track` / `division`. */
function scoringAt(c: ResolvedConfig, track: string | null, division: string | null) {
  const s = c.scoring;
  let criteria: Sourced<readonly CriterionConfig[]> = { value: s.criteria, path: "scoring.criteria" };
  let formula: Sourced<string | null> = { value: s.formula, path: "scoring.formula" };
  let tieBreak: Sourced<readonly string[]> = { value: s.tie_break, path: "scoring.tie_break" };
  let components: Sourced<{ judge?: number; popular?: number }> = { value: s.components, path: "scoring.components" };
  let overridden = false;
  s.overrides.forEach((o, i) => {
    if (!overrideApplies(o.when, track, division)) return;
    const at = `scoring.overrides[${i}]`;
    overridden = true;
    if (o.criteria !== undefined) criteria = { value: o.criteria, path: `${at}.criteria` };
    if (o.formula !== undefined) formula = { value: o.formula, path: `${at}.formula` };
    if (o.tie_break !== undefined) tieBreak = { value: o.tie_break, path: `${at}.tie_break` };
    if (o.components !== undefined) components = { value: o.components, path: `${at}.components` };
  });
  return { criteria, formula, tieBreak, components, overridden };
}

// ── V7, V8, V10, V11, V12 ────────────────────────────────────────────────────────────────────

const NOTICE_PARTS: readonly { key: "purpose" | "items" | "retention" | "refusal" | "contact"; what: string }[] = [
  { key: "purpose", what: "수집·이용 목적" },
  { key: "items", what: "수집 항목" },
  { key: "retention", what: "보유기간" },
  { key: "refusal", what: "동의 거부 권리와 거부 시 불이익" },
  { key: "contact", what: "문의처" },
];

/**
 * V7 (design doc 10.2): an event's privacy notice has every part the law asks for, and every key
 * it collects (questions and the login email) is among `privacy.items` (PRIV-2). Profiles and
 * presets may leave parts to the layers below.
 */
function checkPrivacy(c: ResolvedConfig): Diagnostic[] {
  if (c.kind !== "event") return [];
  const p = c.privacy;
  const out: Diagnostic[] = [];
  for (const { key, what } of NOTICE_PARTS) {
    const missing = key === "items" ? p.items.length === 0 : key === "retention" ? p.retention?.days_after_event === undefined : !p[key];
    const at = key === "retention" ? "privacy.retention.days_after_event" : `privacy.${key}`;
    if (missing) out.push(error("V7", at, `개인정보 고지에 ${what}이(가) 없습니다. ${at}를 적어 주세요. 개인정보 보호법이 목적·항목·보유기간·거부 시 불이익·문의처의 고지를 요구합니다.`));
  }
  if (p.items.length === 0) return out;
  for (const key of ["email", ...c.intake.fields.map((f) => f.key)]) {
    if (!p.items.includes(key)) out.push(error("V7", "privacy.items", `질문 "${key}"로 받는 값이 개인정보 고지 항목(privacy.items)에 없습니다. 고지하지 않은 항목은 받을 수 없습니다(PRIV-2). privacy.items에 "${key}"를 더하거나 질문을 지워 주세요.`));
  }
  return out;
}

const SECRETS: readonly { re: RegExp; what: string }[] = [
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/, what: "개인 키(PEM, PGP)" },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}/, what: "GitHub 토큰(ghp_, gho_, ghu_, ghs_, ghr_)" },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/, what: "GitHub 토큰(github_pat_)" },
  { re: /\bAIza[0-9A-Za-z_-]{20,}/, what: "Google API 키(AIza)" },
  { re: /\bGOCSPX-[A-Za-z0-9_-]{20,}/, what: "Google OAuth 클라이언트 보안 비밀(GOCSPX-)" },
  { re: /["']private_key["']|\bprivate_key\s*:/, what: "서비스 계정 키(private_key)" },
];

/** V8: secret-looking strings anywhere in the raw files. The secret itself is never echoed. */
function checkSecrets(files: readonly SourceFile[]): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const file of files) {
    file.text.split(/\r?\n/).forEach((line, i) => {
      for (const { re, what } of SECRETS) {
        if (re.test(line)) {
          out.push(error("V8", `${displayPath(file.path)}:${i + 1}`, `비밀로 보이는 값(${what})이 있습니다. 키와 토큰은 설정 파일이 아니라 환경 변수나 스크립트 속성에 두세요.`));
        }
      }
    });
  }
  return out;
}

function checkGithubIdentity(c: ResolvedConfig): Diagnostic[] {
  if (!addonEnabled(c, "github_ops") || c.intake.identity.github.required) return [];
  return [warning("V10", "intake.identity.github.required", "github_ops가 켜져 있는데 신청할 때 GitHub 아이디를 필수로 받지 않습니다. repo에 초대할 계정을 찾지 못할 수 있습니다.")];
}

/** V11: question keys are unique, each roster role is taken by one question, one takes `name`, and no consent takes a built-in key. */
function checkFields(c: ResolvedConfig): Diagnostic[] {
  const out: Diagnostic[] = [];
  const keys = new Map<string, number>();
  const roles = new Map<string, number>();
  c.intake.fields.forEach((f, i) => {
    const first = keys.get(f.key);
    if (first !== undefined) out.push(error("V11", `intake.fields[${i}].key`, `질문 key "${f.key}"가 intake.fields[${first}]와 겹칩니다. key는 시트의 열 이름이라 하나여야 합니다.`));
    else keys.set(f.key, i);
    if (!f.roster) return;
    const taken = roles.get(f.roster);
    if (taken !== undefined) out.push(error("V11", `intake.fields[${i}].roster`, `명단 역할 ${f.roster}를 intake.fields[${taken}]가 이미 맡고 있습니다.`));
    else roles.set(f.roster, i);
  });
  if (!roles.has("name")) out.push(error("V11", "intake.fields", "이름을 받는 질문이 없습니다. 질문 하나에 roster: name을 적어 주세요."));
  c.intake.consents.forEach((k, i) => {
    if (BUILTIN_CONSENTS.some((b) => b.key === k.key)) out.push(error("V11", `intake.consents[${i}].key`, `동의 key "${k.key}"는 키트가 모든 신청서에 넣는 동의(만 14세 이상 확인)와 겹칩니다. 다른 key를 적어 주세요.`));
  });
  return out;
}

/**
 * V12: the layers parsed again from the raw files of the chain, then the merged config itself, so a
 * config built in memory (no files) is checked too. A key a file already broke is reported once.
 */
function checkLocked(c: ResolvedConfig, files: readonly SourceFile[]): Diagnostic[] {
  const fromFiles = checkLockedKeys(layersOf(files));
  const merged = checkLockedKeys([{ file: "병합된 설정", data: c }]).filter((d) => !fromFiles.some((f) => f.path === d.path));
  return [...fromFiles, ...merged];
}

function layersOf(files: readonly SourceFile[]): ConfigLayer[] {
  return files.flatMap((f) => {
    try {
      return [{ file: displayPath(f.path), data: YAML.parse(f.text) as unknown }];
    } catch {
      return [];
    }
  });
}

// ── V14, V15 ─────────────────────────────────────────────────────────────────────────────────

/** V14: known add-ons with valid options; enabled ones are available and have what they need. */
function checkAddons(c: ResolvedConfig): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const [id, entry] of Object.entries(c.addons)) {
    const path = `addons.${id}`;
    const def = findAddon(id);
    if (!def) {
      const known = listAddons().map((a) => a.id);
      out.push(error("V14", path, `알 수 없는 add-on입니다: ${id}. 있는 add-on: ${known.join(", ")}`));
      continue;
    }
    const { enabled, ...options } = entry;
    const parsed = def.options.safeParse(options, KOREAN_ERRORS);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) out.push(error("V14", formatPath([...path.split("."), ...issue.path]), `${def.name} 옵션: ${issue.message}`));
    }
    if (!enabled) continue;
    if (def.status === "planned") out.push(error("V14", path, `${def.name}(${id})는 아직 준비 중이라 켤 수 없습니다.`));
    for (const m of def.requires.modules) {
      if (!c.modules[m]) out.push(error("V14", path, `${def.name}(${id})를 켜려면 module ${m}이 켜져 있어야 합니다.`));
    }
    for (const section of def.requires.config) {
      if ((c as Record<string, unknown>)[section] === undefined) out.push(error("V14", path, `${def.name}(${id})를 켜려면 ${section} 설정이 있어야 합니다.`));
    }
    for (const other of def.requires.addons) {
      if (!addonEnabled(c, other)) out.push(error("V14", path, `${def.name}(${id})를 켜려면 add-on ${other}이 켜져 있어야 합니다.`));
    }
  }
  return out;
}

/**
 * V15: tracks open defined divisions (and per-division prize tables name them), overrides name
 * defined tracks and divisions (and are warned about when they match no track × division),
 * conditions read question keys or email / email_domain / hosted_domain (verified.<key> needs
 * intake.proofs, not declarable yet). Email addresses in a condition are V23 errors (event.json is
 * public). V24: `matches` conditions and question `pattern` / `regex` keys are errors.
 */
function checkReferences(c: ResolvedConfig): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const [id, t] of Object.entries(c.tracks)) {
    t.divisions.forEach((d, i) => {
      if (!Object.hasOwn(c.divisions, d)) out.push(error("V15", `tracks.${id}.divisions[${i}]`, `트랙 ${id}가 여는 부문 "${d}"가 divisions에 없습니다.`));
    });
    if (Array.isArray(t.prizes)) continue;
    for (const d of Object.keys(t.prizes)) {
      if (!t.divisions.includes(d)) out.push(error("V15", `tracks.${id}.prizes.${d}`, `상금표의 부문 "${d}"는 트랙 ${id}에서 열리지 않습니다.`));
    }
  }
  const places = teamPlaces(c);
  const whens = [
    ...c.scoring.overrides.map(({ when }, i) => ({ when, at: `scoring.overrides[${i}].when` })),
    ...(c.scoring.stages ?? []).flatMap((st, s) => st.overrides.map(({ when }, i) => ({ when, at: `scoring.stages[${s}].overrides[${i}].when` }))),
    ...(c.scoring.final?.overrides ?? []).map(({ when }, i) => ({ when, at: `scoring.final.overrides[${i}].when` })),
  ];
  whens.forEach(({ when, at }) => {
    const trackOk = when.track === undefined || Object.hasOwn(c.tracks, when.track);
    const divisionOk = when.division === undefined || Object.hasOwn(c.divisions, when.division);
    if (!trackOk) out.push(error("V15", `${at}.track`, `덮어쓰기가 가리키는 트랙 "${when.track}"이 tracks에 없습니다.`));
    if (!divisionOk) out.push(error("V15", `${at}.division`, `덮어쓰기가 가리키는 부문 "${when.division}"이 divisions에 없습니다.`));
    if (trackOk && divisionOk && !places.some((p) => overrideApplies(when, p.track, p.division))) {
      out.push(warning("V15", at, "이 덮어쓰기에 맞는 트랙 · 부문이 없어 어느 팀에도 쓰이지 않습니다. 부문이 그 트랙의 divisions에 있는지 확인하세요."));
    }
  });

  const fields = new Set(["email", "email_domain", "hosted_domain", ...c.intake.fields.map((f) => f.key)]);
  const walk = (cond: Cond, at: string): void => {
    if ("all" in cond) return cond.all.forEach((child, i) => walk(child, `${at}.all[${i}]`));
    if ("any" in cond) return cond.any.forEach((child, i) => walk(child, `${at}.any[${i}]`));
    if ("not" in cond) return walk(cond.not, `${at}.not`);
    if (!("field" in cond)) return;
    if (cond.field.startsWith("verified.")) {
      // Proof keys come with intake.proofs (APP-6), which this config version cannot declare yet.
      out.push(error("V15", `${at}.field`, `조건이 읽는 증빙 "${cond.field.slice(9)}"가 intake.proofs에 없습니다. 질문 key나 email, email_domain, hosted_domain을 적어 주세요.`));
    } else if (!fields.has(cond.field)) {
      out.push(error("V15", `${at}.field`, `조건이 읽는 질문 "${cond.field}"가 intake.fields에 없습니다. 질문 key나 email, email_domain, hosted_domain을 적어 주세요.`));
    }
    if (Object.hasOwn(cond, "matches")) out.push(error("V24", `${at}.matches`, MATCHES_REMOVED));
  };
  for (const [id, d] of Object.entries(c.divisions)) walk(d.when, `divisions.${id}.when`);
  for (const [id, b] of Object.entries(c.bonuses)) walk(b.when as Cond, `bonuses.${id}.when`);
  c.prizes.forEach((p, i) => p.eligible && walk(p.eligible.when as Cond, `prizes[${i}].eligible.when`));
  c.intake.eligibility.forEach((rule, i) => walk(rule.when, `intake.eligibility[${i}].when`));
  c.intake.fields.forEach((f, i) => {
    for (const key of ["pattern", "regex"] as const) {
      if (f[key] !== undefined) out.push(error("V24", `intake.fields[${i}].${key}`, "질문의 정규식(pattern, regex)은 쓸 수 없습니다. format 프리셋(digits, alnum, email, url, github_login)과 길이 제한(max)을 쓰세요."));
    }
  });
  return out;
}

/** V24 for a `matches` condition, with what to write instead (design doc 10.2). */
const MATCHES_REMOVED =
  "정규식 조건(matches)은 v0.5에서 없앴습니다. 형식 검사는 질문의 format(digits, alnum, email, url, github_login)과 길이 제한으로 하세요. 예: { field: student_id, matches: '^\\d{8}$' } 대신 질문 student_id에 format: digits를 적습니다.";

// ── V16, V21, V23 ────────────────────────────────────────────────────────────────────────────

/** Team size when a track does not set team_size (design doc 7.4, D57); an individual track is {1, 1}. */
const TEAM_SIZE = { min: 1, max: 10 } as const;
type Size = { min: number; max: number };
const sizeOf = (t: ResolvedConfig["tracks"][string]): Size => t.team_size ?? (t.unit === "individual" ? { min: 1, max: 1 } : TEAM_SIZE);

/**
 * V16: pick reads a single, number or date question; at_least cannot exceed the team size of a track that opens
 * the division; the last division of a track takes every team; a track fixing divisions at team_lock has a time
 * for it; an individual track's team is one person.
 */
function checkDivisionRules(c: ResolvedConfig): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const [id, d] of Object.entries(c.divisions)) {
    const rule = d.team_rule;
    const at = `divisions.${id}.team_rule`;
    if (typeof rule === "string") continue;
    if ("pick" in rule) {
      const field = c.intake.fields.find((f) => f.key === rule.pick.by);
      if (!field || !["single", "number", "date"].includes(field.type)) {
        out.push(error("V16", at, `팀 정량자가 올바르지 않습니다: pick.by "${rule.pick.by}"는 single, number, date 형식의 질문이어야 합니다.`));
      }
    }
    // Individual tracks read only when (D45), so their size does not limit a team rule.
    const maxes = Object.values(c.tracks).filter((t) => t.unit !== "individual" && t.divisions.includes(id)).map((t) => sizeOf(t).max);
    const max = maxes.length ? Math.min(...maxes) : TEAM_SIZE.max;
    if ("at_least" in rule && rule.at_least > max) {
      out.push(warning("V16", at, `팀원이 최대 ${max}명이라 ${rule.at_least}명 이상은 만족할 수 없습니다.`));
    }
  }
  for (const [id, t] of Object.entries(c.tracks)) {
    if (t.unit === "individual" && t.team_size && (t.team_size.min !== 1 || t.team_size.max !== 1)) {
      out.push(error("V16", `tracks.${id}.team_size`, "개인 단위 트랙의 팀 인원은 1명입니다. team_size를 지우거나 { min: 1, max: 1 }로 적어 주세요."));
    }
    const last = t.divisions[t.divisions.length - 1];
    if (last === undefined) continue;
    if (t.division_as_of === "team_lock") out.push(info("V16", `tracks.${id}.division_as_of`, "팀 잠금 시각이 없어 운영진이 팀을 잠글 때 부문을 고정합니다."));
    const def = Object.hasOwn(c.divisions, last) ? c.divisions[last] : undefined;
    if (def && !takesEveryTeam(def.when, def.team_rule, t.unit === "individual", sizeOf(t))) {
      out.push(warning("V16", `tracks.${id}.divisions`, "어느 부문에도 들어가지 못하는 팀이 생길 수 있습니다. 마지막 부문을 when: {}, team_rule: all_members로 두면 모든 팀이 들어갑니다."));
    }
  }
  return out;
}

/** True for every team the track allows: no condition, and a rule that a full pass always meets (design doc 10.2). */
function takesEveryTeam(when: Cond, rule: TeamRule, individual: boolean, size: Size): boolean {
  const open = Object.keys(when).length === 0 || ("all" in when && when.all.length === 0);
  if (!open || individual) return open;
  if (typeof rule === "string") return ["all_members", "any_member", "majority"].includes(rule);
  return "ratio" in rule || ("at_least" in rule && rule.at_least <= size.min) || ("at_most" in rule && rule.at_most >= size.max);
}

const RRN_WORDS = ["주민등록", "주민번호", "주민앞자리", "주민뒷자리", "residentregistration", "jumin"];
const RRN_MASKS = [/[0-9#*xX○]{6}-[0-9#*xX○]{7}/, /-[1-4][#*xX○]{6}/];
const OTHER_ID_WORDS = ["외국인등록", "여권번호", "운전면허번호", "passport"];

/** V21: questions that look like they ask for a resident registration number, or another unique identifier (design doc 10.3). */
function checkIdentifiers(c: ResolvedConfig): Diagnostic[] {
  const out: Diagnostic[] = [];
  c.intake.fields.forEach((f, i) => {
    const raw = [f.key, f.label, f.placeholder, f.section, ...(f.options ?? [])].filter((x): x is string => typeof x === "string").join("\n");
    const clean = raw.toLowerCase().replace(/[\s\-_·./]/g, "");
    const words = f.key.toLowerCase().split(/[^a-z0-9]/);
    const at = `intake.fields[${i}]`;
    if (RRN_WORDS.some((w) => clean.includes(w)) || words.includes("rrn") || RRN_MASKS.some((re) => re.test(raw))) {
      out.push(error("V21", at, `주민등록번호를 받는 것으로 보이는 질문입니다(질문 "${f.key}"). 법령 근거 없이 주민등록번호를 받을 수 없습니다(개인정보 보호법 제24조의2). 질문을 지우고 나이가 필요하면 연령대를, 본인 확인은 Google 로그인을 쓰세요.`));
    } else if (OTHER_ID_WORDS.some((w) => clean.includes(w))) {
      out.push(warning("V21", at, `고유식별정보를 받는 것으로 보이는 질문입니다(질문 "${f.key}"). 별도 동의와 법적 근거가 필요합니다(개인정보 보호법 제24조). 꼭 필요한지 확인해 주세요.`));
    }
  });
  return out;
}

const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif|svg|avif)$/i;
const MB = 1_000_000;
const KB300 = 300_000;

/** V22 (design doc 10.3): local and data: site images within 1 MB (error) and 300 KB (warning); remote ones cannot be measured. */
function checkImages(assets: readonly AssetRef[] | undefined): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const a of assets ?? []) {
    let size: number;
    if (a.value.startsWith("https://")) {
      out.push({ ...warning("V22", a.key, `${a.key}의 원격 이미지는 크기를 확인하지 못했습니다. 첫 화면이 느려지지 않게 300 KB 이하인지 확인해 주세요. 이미지를 사이트 저장소에 올려 상대 경로로 쓰면 check가 크기를 잽니다.`), code: "REMOTE_IMAGE" });
      continue;
    }
    if (a.value.startsWith("data:")) {
      const comma = a.value.indexOf(",");
      // Trailing "=" padding counted with a loop, not /=+$/ (polynomial backtracking on long "=" runs).
      let end = a.value.length;
      while (comma >= 0 && end > comma + 1 && a.value.charCodeAt(end - 1) === 61) end--;
      size = Math.floor(((comma < 0 ? 0 : end - comma - 1) * 3) / 4);
    } else {
      if (!a.file) continue;
      if (!IMAGE_EXT.test(a.value)) {
        out.push(error("V22", a.key, `이미지 파일이 아닙니다: ${a.value}. png, jpg, webp, gif, svg, avif 파일을 쓰세요.`));
        continue;
      }
      try {
        size = statSync(path.resolve(path.dirname(a.file), a.value)).size;
      } catch {
        out.push(error("V22", a.key, `이미지 파일을 찾을 수 없습니다: ${a.value}. 경로는 그 값을 적은 설정 파일(${displayPath(a.file)})의 폴더 기준입니다.`));
        continue;
      }
    }
    const kb = Math.ceil(size / 1000);
    if (size > MB) out.push(error("V22", a.key, `이미지가 1 MB를 넘습니다(${kb} KB). 첫 화면이 느려집니다. 300 KB 이하로 줄여 주세요.`));
    else if (size > KB300) out.push(warning("V22", a.key, `이미지가 ${kb} KB입니다. 첫 화면이 느려지지 않게 300 KB 이하를 권합니다.`));
  }
  return out;
}

/** An email address somewhere in a string: one local character, "@", a label, ".", a character (design doc 10.3). */
const EMAIL_SHAPE = /[A-Za-z0-9._%+-]@[A-Za-z0-9-]+\.[A-Za-z0-9-]/;
/** The public contacts; the only places event.json may hold an email (org.contact and privacy.contact in config v2). */
const PUBLIC_CONTACTS = ["site.contact", "privacy.contact"];

/**
 * V23: every string value and map key of the public event.json, scanned for secret and email shapes.
 * Skipped when event.json cannot be built because of other errors. Values are never echoed.
 */
function checkPublic(c: ResolvedConfig): Diagnostic[] {
  let json: unknown;
  try {
    json = buildEventJson(c);
  } catch {
    return [];
  }
  const out: Diagnostic[] = [];
  const scan = (text: string, path: string): void => {
    const what = SECRETS.some(({ re }) => re.test(text)) ? "비밀" : EMAIL_SHAPE.test(text) && !PUBLIC_CONTACTS.some((c) => path === c || path.startsWith(`${c}.`)) ? "이메일" : null;
    if (what) out.push(error("V23", `event.json:${path}`, `공개 파일(event.json)에 ${what} 모양 문자열이 있습니다(${path}). 공개 문의처는 site.contact나 privacy.contact에만 적어 주세요.`));
  };
  const walk = (value: unknown, path: string): void => {
    if (typeof value === "string") return scan(value, path);
    if (Array.isArray(value)) return value.forEach((v, i) => walk(v, `${path}[${i}]`));
    if (typeof value !== "object" || value === null) return;
    for (const [k, v] of Object.entries(value)) {
      const at = path === "" ? k : `${path}.${k}`;
      scan(k, at);
      walk(v, at);
    }
  };
  walk(json, "");
  return out;
}
