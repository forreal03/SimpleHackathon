// Types shared by the runtime engines (design doc docs/design/core-engines.md). Everything here is
// JSON-shaped data, so the same values travel through event.json to the Apps Script server.
// Runtime structures use camelCase; formula variables and condition operators keep the snake_case
// people write in YAML (`total_votes`, `domain_in`).

// ── formula ──────────────────────────────────────────────────────────────────────────────────

/** Prefix operators. */
export type UnaryOp = "-" | "not";

/** Infix operators. Comparisons and `and`/`or` give 1 or 0. */
export type BinaryOp = "+" | "-" | "*" | "/" | "^" | "<" | "<=" | ">" | ">=" | "==" | "!=" | "and" | "or";

/** Functions of the formula language (design doc 2.3). */
export type FuncName = "min" | "max" | "sum" | "avg" | "abs" | "sqrt" | "round" | "floor" | "ceil" | "clamp" | "if";

/** Number literal: `{"k":"n","v":0.85}`. */
export interface NumNode {
  k: "n";
  v: number;
}

/** Variable: `{"k":"v","n":"crit.idea"}`. */
export interface VarNode {
  k: "v";
  n: string;
}

/** Prefix operation: `{"k":"u","o":"-","a":<Ast>}`. */
export interface UnaryNode {
  k: "u";
  o: UnaryOp;
  a: Ast;
}

/** Infix operation: `{"k":"b","o":"*","a":<Ast>,"b":<Ast>}`. */
export interface BinaryNode {
  k: "b";
  o: BinaryOp;
  a: Ast;
  b: Ast;
}

/** Function call: `{"k":"c","f":"sqrt","a":[<Ast>, ...]}`. */
export interface CallNode {
  k: "c";
  f: FuncName;
  a: Ast[];
}

/** Formula AST as event.json carries it (design doc 2.4). The server interprets only this, never source. */
export type Ast = NumNode | VarNode | UnaryNode | BinaryNode | CallNode;

/** A formula as people wrote it, with its AST. */
export interface CompiledFormula {
  source: string;
  ast: Ast;
}

/** Variable values for one evaluation, e.g. `{ judge: 80, "crit.idea": 21.5, votes: 27 }`. */
export type FormulaVars = Readonly<Record<string, number>>;

/** A numeric fault of evaluate (design doc 2.6): the operation gave 0 instead. */
export type FormulaWarningCode = "DIV0" | "SQRT_NEG" | "NONFINITE";

/** One fault, with the AST path of the operation, e.g. `$.b.a[1]`. */
export interface FormulaWarning {
  code: FormulaWarningCode;
  path: string;
}

/** Result of evaluate: the value, and each (code, path) fault once, in the order they happened. */
export interface Evaluation {
  value: number;
  warnings: FormulaWarning[];
}

export type AstIssueCode =
  | "A_NOT_NODE"
  | "A_KEYS"
  | "A_KIND"
  | "A_NUMBER"
  | "A_NAME"
  | "A_VAR_NOT_ALLOWED"
  | "A_OP"
  | "A_EXPONENT"
  | "A_FUNC"
  | "A_ARGS"
  | "A_ARITY"
  | "A_ROUND_DIGITS"
  | "A_NODE_LIMIT"
  | "A_DEPTH_LIMIT";

/** A problem validateAst found. `path` points into the AST, e.g. `$.a[1].b`; `message` is Korean. */
export interface AstIssue {
  path: string;
  code: AstIssueCode;
  message: string;
}

/** validateAst result: the input typed as an Ast, or every problem found. */
export type AstCheck = { ok: true; ast: Ast } | { ok: false; errors: AstIssue[] };

export type CompileErrorCode =
  | "F_EMPTY"
  | "F_TOO_LONG"
  | "F_CHAR"
  | "F_NUMBER"
  | "F_NUMBER_LIMIT"
  | "F_NAME_CASE"
  | "F_NAME_SEGMENTS"
  | "F_FORBIDDEN_NAME"
  | "F_RESERVED"
  | "F_UNKNOWN_FUNCTION"
  | "F_UNKNOWN_NAME"
  | "F_ADDON_OFF"
  | "F_ARITY"
  | "F_ARG_LIMIT"
  | "F_ROUND_DIGITS"
  | "F_EXPONENT"
  | "F_POW_CHAIN"
  | "F_NEG_POW"
  | "F_CMP_CHAIN"
  | "F_NOT_PLACEMENT"
  | "F_PAREN"
  | "F_COMMA"
  | "F_EXPECTED_VALUE"
  | "F_EXPECTED_OPERATOR"
  | "F_NODE_LIMIT"
  | "F_DEPTH_LIMIT"
  | "F_INTERNAL";

/**
 * A compile problem (design doc 2.8). `pos` is a 0-based index into the source; `message` (Korean)
 * already says where ("12번째 글자 근처: ..."); `suggestion` is a close name when there is one.
 */
export interface CompileError {
  pos: number;
  code: CompileErrorCode;
  message: string;
  suggestion?: string;
}

/** compileFormula result. */
export type CompileResult = { ok: true; ast: Ast } | { ok: false; errors: CompileError[] };

// ── scoring & ranking ────────────────────────────────────────────────────────────────────────

/** One node of the criteria tree. Leaves are the cells judges fill in. */
export interface Criterion {
  /** Unique across the whole tree; formulas read it as `crit.<key>` and `critmax.<key>`. */
  key: string;
  name: string;
  /** Multiplier in the parent's weighted sum (or in the judge total for a top-level node). Config default 1. */
  weight: number;
  /** Highest score a judge may enter. Required on a leaf; a parent's full marks come from its children. */
  max?: number;
  /** Lowest score a judge may enter on a leaf (rubric scale). Default 0. */
  min?: number;
  /** Sub-criteria. A criterion without children (or with an empty list) is a leaf. */
  children?: Criterion[];
}

export type JudgeAggregateMethod = "mean" | "median" | "trimmed_mean";

/** How judge totals become one team score J. */
export interface JudgeAggregate {
  method: JudgeAggregateMethod;
  /** trimmed_mean: judges dropped from each end, only when there are more than 2 × trim of them. */
  trim?: number;
}

export type PopularNormalizeMethod = "share_of_max" | "capped_sqrt";

/** How a team's votes become `popular` (0–100). */
export interface PopularNormalize {
  method: PopularNormalizeMethod;
  /** capped_sqrt: full marks at this multiple of the group's average votes (the reference case uses 2). */
  fullAtMultiple?: number;
}

/** Values a weighted-sum final score can use: value(judge) = J, value(popular) = popular. */
export type ComponentKey = "judge" | "popular";

/** Weights of the final score when there is no formula: S = Σ components[k] × value(k). */
export type Components = Partial<Record<ComponentKey, number>>;

/** Teams with equal values for these keys are ranked (and their votes normalized) together. */
export type RankGroupKey = "track" | "division";

/**
 * Normalized scoring settings the runtime works with: defaults filled in, formulas compiled.
 * The build step derives it from the YAML `scoring` section (snake_case) and puts it in event.json
 * as is, so the server can pass event.json's `scoring` straight to computeTeamScores.
 */
export interface ScoringConfig {
  criteria: Criterion[];
  /** Input unit for judges, e.g. 0.01. Entered scores are rounded to it. */
  inputStep: number;
  judgeAggregate: JudgeAggregate;
  /** Count only judges who filled in every leaf for the team. */
  requireComplete: boolean;
  /** Used when there is no formula. */
  components: Components;
  popularNormalize: PopularNormalize;
  /** Final-score formula. Absent or null: the weighted sum of `components`. */
  formula?: CompiledFormula | null;
  /** Digits for the final score and tie-break comparisons (0–6). */
  precision: number;
  /** Tie-break formulas, compared in order, larger first. */
  tieBreak: CompiledFormula[];
  rankGroups: RankGroupKey[];
  /** Per track/division replacements, applied in order (later entries win). */
  overrides: ScoringOverride[];
}

/** Which teams an override applies to. Every key given must match; `{}` matches every team. */
export interface OverrideWhen {
  track?: string;
  division?: string;
}

/**
 * Replaces the listed fields for matching teams; fields not given keep the base value.
 * `formula: null` switches matching teams back to the weighted sum.
 */
export type ScoringOverride = { when: OverrideWhen } & Partial<Omit<ScoringConfig, "overrides" | "rankGroups">>;

/** One judge's scores for one team. */
export interface JudgeSheet {
  /** Judge id (stable within the event). */
  judge: string;
  /** Team id (TeamRef.id). */
  team: string;
  /** Leaf key → entered score. A leaf missing here, or null, has not been entered. */
  scores: Readonly<Record<string, number | null>>;
}

/** A team as scoring and ranking see it. */
export interface TeamRef {
  id: string;
  track: string;
  /** Division id; null when the team's track has no divisions. */
  division: string | null;
}

/** Valid votes per team id. A team missing here has 0 votes. */
export type TeamVotes = Readonly<Record<string, number>>;

/** Popular-vote values of one team; its rank group supplies the totals. */
export interface PopularValues {
  votes: number;
  totalVotes: number;
  /** totalVotes / teamCount (0 for an empty group). */
  avgVotes: number;
  maxVotes: number;
  teamCount: number;
  /** votes normalized to 0–100 with popularNormalize. */
  popular: number;
}

/** computeTeamScores output for one team. */
export interface TeamScore extends TeamRef {
  /** J: judge totals aggregated with judgeAggregate (max_total scale; 0 when unscored). */
  judge: number;
  /** Judges counted after requireComplete. */
  judges: number;
  /** No judge could be counted, so judge = 0 and judges = 0. */
  unscored: boolean;
  /** crit.<key> for every criterion (leaf or parent): per-judge points aggregated with judgeAggregate. */
  crit: Record<string, number>;
  /** Null when votes were not given (popular_vote off). */
  popularVote: PopularValues | null;
  /** Final score S before rounding. */
  rawScore: number;
  /** S rounded to precision; ranking and display use this. */
  score: number;
  /** tie_break values in config order, each rounded to precision. */
  tieBreak: number[];
  /** Formula warnings for this team (Korean). */
  warnings: string[];
}

/** rankTeams output for one team. */
export interface RankedTeam extends TeamScore {
  /** Rank-group key: the team's rankGroups values joined with "/", a null division left out ("hackathon/student"). */
  group: string;
  /** 1-based rank in its group; equal teams share a rank (1, 2, 2, 4). */
  rank: number;
}

/** One row of a prize table: `teams` teams receive `place`. */
export interface PrizeSpec {
  place: number;
  teams: number;
  amount?: number;
  label?: string;
}

/** `tracks.<id>.prizes`: one table for every rank group of the track, or one table per division id. */
export type TrackPrizes = PrizeSpec[] | Readonly<Record<string, PrizeSpec[]>>;

/** One PrizeSpec row of one rank group, filled in. */
export interface PrizeAward {
  group: string;
  place: number;
  amount?: number;
  label?: string;
  /** Winning team ids in rank order; empty when the prize stays unawarded. */
  teams: string[];
  /** A tie at the boundary gave this prize to more teams than the row's `teams`. */
  tieExpanded: boolean;
}

// ── conditions, eligibility, divisions (design doc 7) ────────────────────────────────────────

export type CondScalar = string | number | boolean;

export type CondOp = "eq" | "ne" | "in" | "nin" | "gt" | "gte" | "lt" | "lte" | "exists" | "domain_in";

/** `{}`: always true. */
export type AlwaysCond = Record<string, never>;

export interface AllCond {
  all: Cond[];
}

export interface AnyCond {
  any: Cond[];
}

export interface NotCond {
  not: Cond;
}

/**
 * A check on one field, with exactly one operator (design doc 7.1). `field` is a question key or a
 * special name: `email`, `email_domain`, `hosted_domain`, `verified.<key>`. On a multi answer (an
 * array) `eq`/`in` pass when any element matches and `nin` passes when none does.
 */
export interface FieldCond {
  field: string;
  eq?: CondScalar;
  ne?: CondScalar;
  in?: CondScalar[];
  nin?: CondScalar[];
  /** Number, or "YYYY-MM-DD" compared with dates only (same for gte, lt, lte). */
  gt?: CondScalar;
  gte?: CondScalar;
  lt?: CondScalar;
  lte?: CondScalar;
  exists?: boolean;
  /** Domains; a value matches a domain or any domain under it. */
  domain_in?: string[];
}

/** Condition language of design doc 7.1, written in YAML/JSON. */
export type Cond = AlwaysCond | AllCond | AnyCond | NotCond | FieldCond;

/** A form answer: multi answers are arrays, dates are "YYYY-MM-DD". */
export type Answer = string | number | boolean | string[] | null;

/** What conditions are evaluated against (design doc 7.2). */
export interface Person {
  /** Verified email from the Google ID token, never a form answer. Also gives `email_domain`. */
  email: string;
  /** `hd` of the ID token (Google Workspace accounts only). */
  hosted_domain?: string | null;
  /** Answers by question key. */
  answers: Readonly<Record<string, Answer>>;
  /** Proof keys staff have checked, read as `verified.<key>`. */
  verified?: Readonly<Record<string, boolean>>;
}

/** Why a condition failed: condition-side facts only, never anyone's answer. */
export interface CondFailure {
  /** Location in the condition, e.g. "all[1]" or "any[0].not"; "" for the root. */
  path: string;
  /** The field the failed check read; null for a group that failed as a whole. */
  field: string | null;
  /** The failed operator, or the group that failed as a whole. */
  op: CondOp | "all" | "any" | "not";
}

export interface CondResult {
  ok: boolean;
  failed: CondFailure[];
}

/** One `intake.eligibility` entry. `M` is the message type (text, or Localized in config v2). */
export interface EligibilityRule<M = string> {
  when: Cond;
  /** Shown to the applicant when `when` fails. */
  message: M;
}

export interface EligibilityResult<M = string> {
  ok: boolean;
  /** Messages of the failed rules, in rule order. */
  messages: M[];
  /** Indexes of the failed rules. */
  failed: number[];
}

/** Text formats a question can require (design doc 7.8), checked character by character. */
export type FormatPreset = "digits" | "alnum" | "email" | "url" | "github_login";

/** `pick`: the members with the largest (max) or smallest (min) `by` answer are the ones that count. */
export interface PickRule {
  by: string;
  order: "max" | "min";
  /** Filled in by build from the question type: single → rank (by option order), number, date. */
  kind?: "rank" | "number" | "date";
  /** For kind rank: the option values, later ones larger. */
  rank?: string[];
}

/** How a team qualifies for a division from its members (design doc 7.4). */
export type TeamRule =
  | "all_members"
  | "any_member"
  | "no_member"
  | "majority"
  | "leader"
  | { at_least: number }
  | { at_most: number }
  | { ratio: number }
  | { pick: PickRule };

/** A team member. `id` is an internal id (never an email). */
export interface TeamMember {
  id: string;
  role: "leader" | "member";
  person: Person;
}

/** teamRuleHolds result: counts only, no sentences (design doc 7.4, 7.7). */
export interface QuantifierResult {
  ok: boolean;
  /** "all_members", "at_least", "pick", "individual", ... */
  rule: string;
  /** Members who meet `when` (for pick and leader: among the members that count). */
  passed: number;
  /** Members judged (for pick: the members that count; for leader: the leaders). */
  total: number;
  /** Members needed, when the rule has such a number. */
  need: number | null;
  /** Failures of the members judged, merged (first occurrence order). */
  failed: CondFailure[];
}

/** `divisions.<id>` as event.json carries it. */
export interface DivisionDef {
  name: string;
  when: Cond;
  team_rule: TeamRule;
}

/** declared: the team picks and the server checks; auto: the first division in order that fits. */
export type DivisionMode = "declared" | "auto";

/** When a team's division is fixed (design doc 7.6). */
export type DivisionAsOf = "application" | "team_lock" | "submission";

/** A track's division settings as event.json carries them. */
export interface DivisionTrack {
  /** Division ids open in this track, in order. Empty: no divisions. */
  divisions: readonly string[];
  division_mode: DivisionMode;
  /** individual: the one member's answers decide, without a quantifier. */
  unit?: "team" | "individual" | "organization";
}

export interface DivisionInput {
  track: DivisionTrack;
  divisions: Readonly<Record<string, DivisionDef>>;
  members: readonly TeamMember[];
  /** The division the team chose (declared mode). */
  declared?: string | null;
  /** Staff override; `reason` (1–500 characters) is never put into results. */
  override?: { division: string; reason: string } | null;
}

/** Why a team did or did not fit one division: codes and counts, no sentences (design doc 7.5). */
export interface DivisionReason {
  division: string;
  ok: boolean;
  rule: string;
  /** k of at_least / at_most. */
  k: number | null;
  /** R = round(x × 1000000) of ratio. */
  ratio_ppm: number | null;
  pick: { by: string; order: "max" | "min" } | null;
  passed: number;
  total: number;
  need: number | null;
  failed: CondFailure[];
}

export type DivisionProblem = "NO_MATCH" | "NOT_DECLARED" | "DECLARED_NOT_OPEN" | "DECLARED_NOT_MET" | "OVERRIDE_NOT_OPEN";

export interface DivisionResult {
  division: string | null;
  /** False blocks the team lock. */
  ok: boolean;
  source: "auto" | "declared" | "override" | "none";
  reasons: DivisionReason[];
  /** Set only when `ok` is false. */
  problem: DivisionProblem | null;
}

/** A division fixed at `as_of` (design doc 7.6). */
export interface DivisionRecord {
  division: string | null;
  ok: boolean;
  reasons: DivisionReason[];
  /** Member ids when fixed, ascending. */
  members: string[];
  as_of: DivisionAsOf;
  at: string;
  rule_revision: number;
  source: DivisionResult["source"];
  /** Never published. */
  override_reason: string | null;
}

export interface DivisionReview {
  review: boolean;
  reasons: ("MEMBERS_CHANGED" | "DIVISION_CHANGED" | "NOT_ELIGIBLE" | "OVERRIDE_NOT_OPEN")[];
}

// ── Rules bundle: application check, schedule windows, _config shape (design doc 7.10, 8.3, 11.2) ──────────────

/** A question of `intake.fields` as event.json and _config carry it. */
export interface IntakeField {
  key: string;
  label?: string;
  type: "text" | "tel" | "textarea" | "single" | "multi" | "github" | "number" | "date";
  required?: boolean;
  /** Longest answer in code points; defaults per type (FIELD_MAX_LENGTH). */
  max?: number;
  format?: FormatPreset;
  options?: string[];
  /** multi: choices that may not be picked together with another one. */
  solo?: string[];
  section?: string;
  roster?: "name" | "github_login" | "team_hint";
}

/** `intake` as event.json and _config carry it. */
export interface PublicIntake {
  identity: { email_domains?: string[]; hosted_domains?: string[]; github?: { required?: boolean; verify?: string } };
  eligibility: EligibilityRule[];
  fields: IntakeField[];
  consents: { key: string; text: string; version: string }[];
}

export interface ApplicationInput {
  /** What the backend took from the verified ID token; the site passes the signed-in account. */
  identity: { email: string; hosted_domain: string | null };
  answers: Record<string, unknown>;
  /** Consent key → the version the applicant agreed to. */
  accepted: Record<string, string>;
  /** Staff's override of the eligibility rules for this person (design doc 7.9). */
  eligibility_override?: { reason: string } | null;
}

export type FieldErrorCode = "IDENTITY_DOMAIN" | "IDENTITY_HOSTED_DOMAIN" | "REQUIRED" | "TYPE" | "FORMAT" | "LENGTH" | "OPTION" | "SOLO" | "CONSENT";

/** One problem with one answer; the words come from the string tables (design doc 7.7), never the answer itself. */
export interface FieldError {
  key: string;
  code: FieldErrorCode;
  params: Record<string, string | number>;
}

export interface ApplicationCheck {
  ok: boolean;
  /** Cleaned answers of the configured questions, in config order. */
  values: Record<string, Answer>;
  /** Answers to keys that are not questions: dropped, only counted (PRIV-2). */
  dropped: number;
  errors: FieldError[];
  eligibility: { ok: boolean; overridden: boolean; messages: string[]; failed: number[] };
}

/** What trackWindows reads: event.json or the config of _config. */
export interface ScheduleSource {
  schedule: {
    recruit?: { open?: string; close?: string };
    main?: { start?: string; end?: string; submit_deadline?: string; grace_min?: number };
    score_until?: string;
    results_at?: string;
  };
  tracks: Record<string, { submit_deadline?: string; vote?: { from: string; until: string } }>;
  addons?: Record<string, { enabled?: boolean } | Record<string, unknown>>;
}

/** The effective times of one track, or of the event when track is null (design doc 8.3). */
export interface TrackWindows {
  recruit: { open: string | null; close: string | null };
  submit_deadline: string | null;
  grace_min: number;
  /** isoToMs(submit_deadline) + grace_min minutes: the last accepted moment. */
  accept_until_ms: number | null;
  /** Only with popular_vote on. */
  vote: { from: string; until: string } | null;
  score_until: string | null;
  results_at: string | null;
}

export type RecruitState = "before" | "open" | "closed";

/**
 * The sheet's _config tab (design doc 11.2): the event's config at one revision. `config` is the resolved config
 * without the MCP-only `roster` section; secrets are never in it (V8). public_hash is the config_hash of the
 * event.json of the same revision.
 */
export interface ConfigTab {
  kind: "config";
  schema: 2;
  kit: { version: string };
  revision: number;
  config_hash: string;
  public_hash: string;
  config: {
    event: { id: string; timezone?: string; [k: string]: unknown };
    site: { google_client_id?: string; [k: string]: unknown };
    intake: PublicIntake;
    modules: Record<string, boolean>;
    addons: Record<string, Record<string, unknown>>;
    [k: string]: unknown;
  } & ScheduleSource;
}

/** What selfTest runs: a function of the rules bundle, its arguments as JSON, and the expected result as JSON. */
export interface SelfTestVector {
  name: string;
  fn: "evaluateCondition" | "roundHalfAway" | "isoToMs" | "checkFormat" | "trackWindows" | "validateApplication" | "recruitState";
  args: unknown[];
  /** A path into the result to compare ("" for the whole result), and the expected value there. */
  pick: string;
  want: unknown;
}
