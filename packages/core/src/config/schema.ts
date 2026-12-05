// zod schemas for config v2 files (design doc 6.1). A file in an extends chain is checked for its
// header only, because layers may be partial and hold merge directives; the merged result is
// checked in full by ResolvedConfigSchema, which also fills in the defaults.
import { z } from "zod";
import { COND_LIMITS, COND_OPS } from "../runtime/conditions.js";
import type { Cond } from "../runtime/types.js";
import type { Diagnostic } from "./check.js";

export const CONFIG_KINDS = ["event", "profile", "preset"] as const;
export type ConfigKind = (typeof CONFIG_KINDS)[number];

/** Keys that describe a file rather than the event; they are not merged into the config. */
export const HEADER_KEYS = ["schema", "kind", "extends", "version"] as const;

/** One YAML file as written: `schema: 2`, its kind, what it extends; other sections pass through. */
export const ConfigFileSchema = z
  .looseObject({
    schema: z.literal(2),
    kind: z.enum(CONFIG_KINDS),
    extends: z.union([z.string(), z.array(z.string())]).optional(),
    /** Major version of a preset; `preset:<name>@<major>` must name it. */
    version: z.number().int().min(1).optional(),
  })
  .superRefine((file, ctx) => {
    if (file.kind === "preset" && file.version === undefined) {
      ctx.addIssue({ code: "custom", path: ["version"], message: "preset 파일에는 major 버전(version)이 있어야 합니다." });
    }
  });
export type ConfigFile = z.infer<typeof ConfigFileSchema>;

// ── conditions (design doc 7.1) ──────────────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COND_KINDS = ["all", "any", "not", "field"];
/** `matches` is accepted here so that V24 can say exactly what replaced it; the runtime refuses it. */
const SCHEMA_OPS: readonly string[] = [...COND_OPS, "matches"];
const LIMIT_TEXT = `조건은 중첩 ${COND_LIMITS.depth}단계, 조건 ${COND_LIMITS.nodes}개, 목록 ${COND_LIMITS.list}개, 글자 값 ${COND_LIMITS.text}자까지 적을 수 있습니다.`;
const COND_SHAPES = "{}, { all: [...] }, { any: [...] }, { not: ... }, { field: ..., <연산자>: ... }";

interface CondIssue {
  path: (string | number)[];
  message: string;
}

const isScalar = (v: unknown) => typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));
const isList = (v: unknown, item: (x: unknown) => boolean) => Array.isArray(v) && v.length >= 1 && v.length <= COND_LIMITS.list && v.every(item);

/** What is wrong with the value an operator got, or null. */
function opValueProblem(op: string, value: unknown): string | null {
  const long = (Array.isArray(value) ? value : [value]).some((v) => typeof v === "string" && v.length > COND_LIMITS.text);
  if (long) return `글자 값은 ${COND_LIMITS.text}자까지 적을 수 있습니다.`;
  switch (op) {
    case "eq":
    case "ne":
      return isScalar(value) ? null : "문자열, 숫자, true·false 중 하나를 적어야 합니다.";
    case "in":
    case "nin":
      return isList(value, isScalar) ? null : `문자열, 숫자, true·false의 목록(1~${COND_LIMITS.list}개)을 적어야 합니다.`;
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return (typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && DATE_RE.test(value))
        ? null
        : "숫자나 YYYY-MM-DD 날짜를 적어야 합니다.";
    case "matches":
      return typeof value === "string" ? null : "정규식을 문자열로 적어야 합니다.";
    case "exists":
      return typeof value === "boolean" ? null : "true나 false를 적어야 합니다.";
    default:
      return isList(value, (d) => typeof d === "string" && d !== "") ? null : `도메인 목록(1~${COND_LIMITS.list}개)을 적어야 합니다.`;
  }
}

/** Shape problems first; a condition over the limits gets one issue at its root (design doc 7.1). */
function condProblems(value: unknown): CondIssue[] {
  const issues = condIssues(value, [], 0);
  if (issues.length > 0) return issues;
  let nodes = 0;
  const count = (c: unknown): void => {
    nodes++;
    const o = c as Record<string, unknown>;
    for (const k of ["all", "any"]) if (Array.isArray(o[k])) (o[k] as unknown[]).forEach(count);
    if (typeof o.not === "object") count(o.not);
  };
  count(value);
  return nodes > COND_LIMITS.nodes ? [{ path: [], message: LIMIT_TEXT }] : [];
}

function condIssues(value: unknown, path: (string | number)[], depth: number): CondIssue[] {
  if (depth > COND_LIMITS.depth) return [{ path, message: LIMIT_TEXT }];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [{ path, message: `조건은 ${COND_SHAPES} 중 하나로 적어야 합니다.` }];
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length === 0) return [];
  const kinds = COND_KINDS.filter((k) => keys.includes(k));
  if (kinds.length !== 1) {
    const message = kinds.length === 0 ? `알 수 없는 조건입니다(${keys.join(", ")}). ${COND_SHAPES} 중 하나로 적어 주세요.` : `조건 하나에는 ${kinds.join(", ")} 중 하나만 쓸 수 있습니다.`;
    return [{ path, message }];
  }
  const kind = kinds[0]!;
  if (kind !== "field") {
    if (keys.length > 1) return [{ path, message: `${kind} 조건에는 다른 키를 함께 쓸 수 없습니다: ${keys.filter((k) => k !== kind).join(", ")}` }];
    if (kind === "not") return condIssues(obj.not, [...path, "not"], depth + 1);
    const list = obj[kind];
    if (!Array.isArray(list)) return [{ path: [...path, kind], message: `${kind}에는 조건의 목록을 적어야 합니다.` }];
    if (list.length > COND_LIMITS.list) return [{ path: [...path, kind], message: LIMIT_TEXT }];
    return list.flatMap((c, i) => condIssues(c, [...path, kind, i], depth + 1));
  }
  const issues: CondIssue[] = [];
  if (typeof obj.field !== "string" || obj.field === "") issues.push({ path: [...path, "field"], message: "field에는 질문 key를 적어야 합니다." });
  const unknown = keys.filter((k) => k !== "field" && !SCHEMA_OPS.includes(k));
  if (unknown.length > 0) issues.push({ path, message: `알 수 없는 연산자입니다: ${unknown.join(", ")}. 쓸 수 있는 연산자: ${COND_OPS.join(", ")}` });
  const ops = SCHEMA_OPS.filter((op) => keys.includes(op));
  if (ops.length !== 1 && unknown.length === 0) issues.push({ path, message: "field 조건에는 연산자를 정확히 하나 적어야 합니다." });
  for (const op of ops) {
    const problem = opValueProblem(op, obj[op]);
    if (problem) issues.push({ path: [...path, op], message: `${op}: ${problem}` });
  }
  return issues;
}

/** The condition language, checked by hand so every problem gets a precise Korean message. */
export const CondSchema = z.custom<Cond>().superRefine((value, ctx) => {
  for (const issue of condProblems(value)) ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
});

// ── scoring (design doc 3.1) ─────────────────────────────────────────────────────────────────

/** A criterion as written in YAML; weight defaults to 1 when the runtime config is built. */
export interface CriterionConfig {
  key: string;
  name: string;
  weight?: number;
  max?: number;
  children?: CriterionConfig[];
}

const CriterionSchema: z.ZodType<CriterionConfig> = z.lazy(() =>
  z.strictObject({
    key: z.string().min(1),
    name: z.string().min(1),
    weight: z.number().optional(),
    max: z.number().optional(),
    children: z.array(CriterionSchema).optional(),
  }),
);

/** Fields a scoring override may replace; no defaults here, so an override holds only what it sets. */
const scoringFields = {
  criteria: z.array(CriterionSchema),
  input_step: z.number().positive(),
  judge_aggregate: z.strictObject({ method: z.enum(["mean", "median", "trimmed_mean"]), trim: z.number().int().min(1).optional() }),
  require_complete: z.boolean(),
  components: z.strictObject({ judge: z.number().min(0).optional(), popular: z.number().min(0).optional() }),
  popular_normalize: z.strictObject({ method: z.enum(["share_of_max", "capped_sqrt"]), full_at_multiple: z.number().positive().optional() }),
  formula: z.string().nullable(),
  precision: z.number().int().min(0).max(6),
  tie_break: z.array(z.string()),
};

const OverrideSchema = z
  .strictObject(scoringFields)
  .partial()
  .extend({ when: z.strictObject({ track: z.string().optional(), division: z.string().optional() }) });

const RankGroupsSchema = z
  .array(z.enum(["track", "division"]))
  .refine((groups) => groups.includes("track") && new Set(groups).size === groups.length, {
    message: "rank_groups에는 track이 꼭 있어야 하고 같은 값을 두 번 쓸 수 없습니다. 상금표가 트랙마다 있기 때문입니다.",
  });

// ── staged scoring (design doc 4.1, SPEC 7.2) ─────────────────────────────────────────────────

/** A rubric criterion: like the shorthand's, plus `type: gate` and per-leaf `min`/`step`. */
export interface RubricCriterionConfig {
  key: string;
  name: string;
  type?: "score" | "gate";
  weight?: number;
  min?: number;
  max?: number;
  step?: number;
  children?: RubricCriterionConfig[];
}

const RubricCriterionSchema: z.ZodType<RubricCriterionConfig> = z.lazy(() =>
  z.strictObject({
    key: z.string().min(1),
    name: z.string().min(1),
    type: z.enum(["score", "gate"]).optional(),
    weight: z.number().gt(0).max(1000).optional(),
    min: z.number().min(0).optional(),
    max: z.number().gt(0).max(1e6).optional(),
    step: z.number().gt(0).optional(),
    children: z.array(RubricCriterionSchema).optional(),
  }),
);

const RubricSchema = z.strictObject({
  name: z.string().optional(),
  scale: z.strictObject({ min: z.number().min(0).default(0), max: z.number().gt(0).max(1e6).optional(), step: z.number().gt(0).default(0.01) }).prefault({}),
  scale_normalize: z.boolean().default(false),
  criteria: z.array(RubricCriterionSchema).min(1),
});

const AggregateSchema = z.strictObject({ method: z.enum(["mean", "median", "trimmed_mean"]), trim: z.number().int().min(1).optional() });
const PlaceWhen = z.strictObject({ track: z.string().optional(), division: z.string().optional() });

const AdvanceSchema = z
  .strictObject({
    top_n: z.number().int().min(1).optional(),
    top_percent: z.number().gt(0).max(100).optional(),
    min_score: z.number().optional(),
    per: z.array(z.enum(["track", "division"])).default(["track"]),
  })
  .refine((a) => [a.top_n, a.top_percent, a.min_score].filter((x) => x !== undefined).length === 1, "advance에는 top_n, top_percent, min_score 중 정확히 하나를 적습니다.");

const StageSchema = z.strictObject({
  id: z.string().regex(/^[a-z_][a-z0-9_]{0,31}$/, "단계 id는 영문 소문자나 _로 시작해 32자까지 적습니다(식에서 <단계>.judge로 읽음)."),
  name: z.string().optional(),
  rubric: z.string().min(1),
  gate_rule: z.enum(["all", "majority", "any"]).optional(),
  judges_per_project: z.number().int().min(1).max(20).optional(),
  aggregate: AggregateSchema.default({ method: "mean" }),
  normalize: z.strictObject({ method: z.enum(["none", "zscore", "minmax"]), min_entries: z.number().int().min(2).default(5) }).default({ method: "none", min_entries: 5 }),
  require_complete: z.boolean().default(true),
  advance: AdvanceSchema.optional(),
  overrides: z.array(z.strictObject({ when: PlaceWhen, rubric: z.string().optional(), aggregate: AggregateSchema.optional(), require_complete: z.boolean().optional() })).default([]),
});

const FinalSchema = z.strictObject({
  stage: z.string().optional(),
  /** These five fall back to the same keys right under scoring (design doc 4.2), so both places work. */
  formula: z.string().nullable().optional(),
  precision: z.number().int().min(0).max(6).optional(),
  rank_groups: RankGroupsSchema.optional(),
  tie_break: z.array(z.string()).optional(),
  unresolved_tie: z.enum(["manual", "share"]).optional(),
  overrides: z.array(z.strictObject({ when: PlaceWhen, formula: z.string().nullable().optional(), tie_break: z.array(z.string()).optional(), precision: z.number().int().min(0).max(6).optional() })).default([]),
});

/** Declared further down with the divisions; read lazily. */
const TeamRuleRef = z.lazy(() => TeamRuleSchema);

/** `bonuses.<id>` (design doc 5): points a stage adds to teams whose members meet a rule. */
const BonusSchema = z.strictObject({
  name: z.string().optional(),
  stage: z.string().optional(),
  when: CondSchema.default({}),
  team_rule: TeamRuleRef.default("any_member"),
  points: z.number().refine((x) => x !== 0 && Math.abs(x) <= 1e6, "points는 0이 아닌 수이고 절댓값 1,000,000 이하입니다."),
  explain: z.string().optional(),
});

const ScoringSchema = z.strictObject({
  criteria: scoringFields.criteria.default([]),
  input_step: scoringFields.input_step.default(0.01),
  judge_aggregate: scoringFields.judge_aggregate.default({ method: "mean" }),
  require_complete: scoringFields.require_complete.default(true),
  components: scoringFields.components.default({ judge: 1 }),
  popular_normalize: scoringFields.popular_normalize.default({ method: "share_of_max" }),
  formula: scoringFields.formula.default(null),
  precision: scoringFields.precision.default(2),
  /** No default rule (SPEC 7.4, Q15 ④): the interviews ask for one. */
  tie_break: scoringFields.tie_break.default([]),
  rank_groups: RankGroupsSchema.default(["track", "division"]),
  overrides: z.array(OverrideSchema).default([]),
  /** A tie at a prize boundary: manual blocks publishing until staff decide (SPEC 7.4, Q15 ③). */
  unresolved_tie: z.enum(["manual", "share"]).default("manual"),
  /** Locked (V12): only `true` may be written; the lock itself is enforced where stages open (M4). */
  locks: z.strictObject({ rubric_on_stage_open: z.boolean().optional() }).optional(),
  /** Staged form (design doc 4.1); with these the shorthand keys stay empty. */
  rubrics: z.record(z.string().regex(/^[a-z_][a-z0-9_]{0,31}$/, "루브릭 id는 영문 소문자나 _로 시작해 32자까지 적습니다."), RubricSchema).optional(),
  stages: z.array(StageSchema).min(1).optional(),
  final: FinalSchema.optional(),
});

// ── the rest of the event (design doc 6.1) ───────────────────────────────────────────────────

/** Same rule as the MCP server's event ids. */
const EVENT_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
/** Track and division ids. They name rank groups ("hackathon/student"), so no "/". */
const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const Id = z.string().regex(ID_RE, "id는 영문자로 시작하고 영문자, 숫자, _, -로 32자까지 적습니다.");

const PrizeSchema = z.strictObject({
  place: z.number().int().min(1),
  teams: z.number().int().min(1),
  amount: z.number().min(0).optional(),
  label: z.string().optional(),
});

const TrackSchema = z.strictObject({
  /** Short id for GitHub team and repo names (v1 `id`, e.g. "H"). */
  id: z.string().regex(/^[A-Za-z0-9]{1,8}$/, "트랙의 짧은 id는 영문자와 숫자로 8자까지 적습니다.").optional(),
  name: z.string().min(1),
  aliases: z.array(z.string()).default([]),
  teams: z.array(z.string().regex(/^\d+(\s*-\s*\d+)?$/, '팀 번호 범위는 "07"이나 "01-10"처럼 적습니다.')).default([]),
  order: z.number().optional(),
  divisions: z.array(z.string()).default([]),
  division_mode: z.enum(["declared", "auto"]).default("auto"),
  /** When a team's division is fixed (design doc 7.6). */
  division_as_of: z.enum(["application", "team_lock", "submission"]).default("team_lock"),
  /** individual: the one member's answers decide a division, without a team rule (D45). */
  unit: z.enum(["team", "individual", "organization"]).default("team"),
  vote: z.strictObject({ from: z.string(), until: z.string() }).optional(),
  prizes: z.union([z.array(PrizeSchema), z.record(z.string(), z.array(PrizeSchema))]).default([]),
  submit_deadline: z.string().optional(),
  /** Team size bounds (0.1.0 teams.size, design doc 11.6). */
  team_size: z.strictObject({ min: z.number().int().min(1), max: z.number().int().min(1).max(50, "team_size.max는 50 이하입니다(D85).") }).refine((s) => s.min <= s.max, "team_size의 min은 max 이하입니다.").optional(),
});

/** At most six decimal places, like rubric scales (D43). */
const sixDecimals = (x: number) => Math.abs(x * 1e6 - Math.round(x * 1e6)) < 1e-6;

/** Team quantifiers of design doc 7.4. `pick.kind` and `pick.rank` are filled in by build. */
/** `prizes[]` (SPEC 7.4, design doc 6.4): one prize; list order is the allocation order. */
const PrizeEntitySchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "상 id는 영문자나 숫자로 시작하고 영문자, 숫자, _, -로 64자까지 적습니다."),
  name: z.string().optional(),
  scope: z.union([z.enum(["overall", "sponsor", "special"]), z.strictObject({ track: z.string(), division: z.string().optional() })]),
  place: z.number().int().min(1).default(1),
  count: z.number().int().min(1).default(1),
  method: z.enum(["rank", "vote", "manual", "formula"]),
  formula: z.string().optional(),
  ladder: z.string().regex(/^[a-z_][a-z0-9_]{0,31}$/, "사다리 id는 영문 소문자나 _로 시작해 32자까지 적습니다.").optional(),
  opt_in: z.boolean().default(false),
  requires_addon: z.string().optional(),
  eligible: z.strictObject({ when: CondSchema.default({}), team_rule: z.lazy(() => TeamRuleSchema).default("any_member") }).optional(),
  amount: z.number().min(0).optional(),
});

/** `prize_policy` (design doc 6.5). */
const PrizePolicySchema = z.strictObject({
  max_per_team: z.number().int().min(1).nullable().default(null),
  exclusive: z.array(z.array(z.string()).min(2)).default([]),
  allow_vacant: z.boolean().default(true),
});

const TeamRuleSchema = z.union([
  z.enum(["all_members", "any_member", "no_member", "majority", "leader"]),
  z.strictObject({ at_least: z.number().int().min(1) }),
  z.strictObject({ at_most: z.number().int().min(0) }),
  z.strictObject({ ratio: z.number().gt(0).max(1).refine(sixDecimals, "ratio는 소수 6자리까지 적습니다.") }),
  z.strictObject({ pick: z.strictObject({ by: z.string().min(1), order: z.enum(["max", "min"]) }) }),
]);

const DivisionSchema = z.strictObject({
  name: z.string().min(1),
  explain: z.string().optional(),
  when: CondSchema.default({}),
  team_rule: TeamRuleSchema.default("all_members"),
});

const FieldSchema = z
  .strictObject({
    key: z.string().min(1),
    label: z.string().optional(),
    type: z.enum(["text", "tel", "textarea", "single", "multi", "github", "number", "date"]),
    required: z.boolean().default(false),
    placeholder: z.string().optional(),
    max: z.number().int().min(1).optional(),
    /** text only: a format checked character by character (design doc 7.8). */
    format: z.enum(["digits", "alnum", "email", "url", "github_login"]).optional(),
    /** Removed regular expressions; accepted here so that V24 can point at them. */
    pattern: z.unknown().optional(),
    regex: z.unknown().optional(),
    options: z.array(z.string()).optional(),
    /** multi only: choices that clear the others (e.g. "없음"). */
    solo: z.array(z.string()).optional(),
    section: z.string().optional(),
    /** What the answer becomes in the roster. email and google_sub come from the ID token. */
    roster: z.enum(["name", "github_login", "team_hint"]).optional(),
  })
  .superRefine((f, ctx) => {
    const choice = f.type === "single" || f.type === "multi";
    if (choice && !f.options?.length) ctx.addIssue({ code: "custom", path: ["options"], message: `${f.type} 질문에는 보기(options)가 있어야 합니다.` });
    if (!choice && f.options) ctx.addIssue({ code: "custom", path: ["options"], message: "options는 single, multi 질문에만 씁니다." });
    if (f.format && f.type !== "text") ctx.addIssue({ code: "custom", path: ["format"], message: "format은 text 질문에만 씁니다." });
    if (f.solo && f.type !== "multi") ctx.addIssue({ code: "custom", path: ["solo"], message: "solo는 multi 질문에만 씁니다." });
  });

const IntakeSchema = z.strictObject({
  identity: z
    .strictObject({
      /** Locked to "required" (design doc 6.4); V12 reports other values. */
      google_login: z.string().default("required"),
      /** Locked to true. */
      one_per_account: z.boolean().default(true),
      /** Empty: every Google account. */
      email_domains: z.array(z.string()).default([]),
      /** Empty: no limit. Otherwise the ID token's hd must be one of these (case-insensitive, exact). */
      hosted_domains: z.array(z.string()).default([]),
      github: z.strictObject({ required: z.boolean().default(false), verify: z.enum(["format", "exists"]).default("format") }).prefault({}),
    })
    .prefault({}),
  eligibility: z.array(z.strictObject({ when: CondSchema, message: z.string().min(1) })).default([]),
  fields: z.array(FieldSchema).default([]),
  consents: z.array(z.strictObject({ key: z.string().min(1), text: z.string().min(1), version: z.string().min(1) })).default([]),
});

const ScheduleSchema = z.strictObject({
  recruit: z.strictObject({ open: z.string().optional(), close: z.string().optional() }).optional(),
  sessions: z.array(z.strictObject({ id: z.string().min(1), at: z.string(), title: z.string().min(1), place: z.string().optional() })).default([]),
  main: z
    .strictObject({
      start: z.string().optional(),
      end: z.string().optional(),
      submit_deadline: z.string().optional(),
      grace_min: z.number().int().min(0).optional(),
    })
    .optional(),
  score_until: z.string().optional(),
  /** A time, or "off": results open when staff press the button. */
  results_at: z.string().optional(),
});

/** v1 sections the MCP server reads; kept as written until they move into core. */
const passthrough = z.looseObject({});

export const ResolvedConfigSchema = z
  .strictObject({
    schema: z.literal(2),
    kind: z.enum(CONFIG_KINDS),
    event: z
      .strictObject({
        id: z.string().regex(EVENT_ID_RE, "event.id는 영문 소문자, 숫자, -로 적습니다(2~63자).").optional(),
        name: z.string().min(1).optional(),
        timezone: z.string().default("UTC"),
        locale: z.string().default("ko"),
        venue: z.string().optional(),
        organizers: z.array(z.string()).default([]),
      })
      .prefault({}),
    site: z
      .strictObject({
        title: z.string().optional(),
        tagline: z.string().optional(),
        about: z.string().optional(),
        rules: z.string().optional(),
        code_of_conduct: z.string().optional(),
        faq: z.array(z.strictObject({ q: z.string().min(1), a: z.string().min(1) })).optional(),
        policy_links: z.strictObject({
          terms: z.url({ protocol: /^https?$/ }).optional(),
          privacy: z.url({ protocol: /^https?$/ }).optional(),
          code_of_conduct: z.url({ protocol: /^https?$/ }).optional(),
        }).optional(),
        theme: z.strictObject({
          font: z.enum(["system", "web"]).optional(),
          accent: z.string().regex(/^#(?:[0-9a-f]{3}){1,2}$/i).optional(),
          logo: z.string().optional(),
          hero: z.string().optional(),
        }).optional(),
        languages: z.array(z.enum(["ko", "en"])).min(1).optional(),
        sections: z.array(z.strictObject({
          id: z.enum(["hero", "now", "about", "tracks", "schedule", "prizes", "judging", "faq", "sponsors", "contact"]),
          visible: z.boolean().default(true),
          coming_soon: z.boolean().default(false),
        })).optional(),
        sponsors: z.array(z.strictObject({ name: z.string(), url: z.url({ protocol: /^https?$/ }).optional() })).optional(),
        strings: z.record(z.string(), z.union([z.string(), z.strictObject({ ko: z.string().optional(), en: z.string().optional() })])).optional(),
        /** An image: a path relative to the file that sets it, https://, or data:image/… (V22 measures it). */
        logo: z
          .string()
          .refine((v) => !/^[a-z][a-z0-9+.-]*:/i.test(v) || /^https:\/\//.test(v) || /^data:image\//.test(v), "이미지는 설정 파일 기준 상대 경로, https:// 주소, data:image/ 값으로 적습니다.")
          .refine((v) => !v.startsWith("/") && !v.split(/[\\/]/).includes(".."), "이미지 경로는 설정 파일 폴더 안의 상대 경로로 적습니다(/로 시작하거나 ..를 쓸 수 없음).")
          .optional(),
        accent: z.string().regex(/^#(?:[0-9a-fA-F]{3}){1,2}$/, 'accent는 "#3b6ef5"처럼 색 코드로 적습니다.').optional(),
        links: z.array(z.strictObject({ label: z.string().min(1), url: z.string().min(1) })).default([]),
        contact: z.strictObject({ email: z.string().optional(), url: z.string().optional() }).optional(),
        /** The participant sign-in OAuth client ID (a public value, SPEC 9.2); the backend checks ID tokens' aud against it. */
        google_client_id: z.string().regex(/^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/, "google_client_id는 Google Cloud 콘솔의 OAuth 클라이언트 ID(…apps.googleusercontent.com)로 적습니다.").optional(),
      })
      .prefault({}),
    schedule: ScheduleSchema.prefault({}),
    tracks: z.record(Id, TrackSchema).default({}),
    divisions: z.record(Id, DivisionSchema).default({}),
    prizes: z.array(PrizeEntitySchema).default([]),
    prize_policy: PrizePolicySchema.prefault({}),
    results: z.strictObject({ public_level: z.enum(["winners", "ranks", "scores"]).default("winners") }).prefault({}),
    bonuses: z.record(z.string().regex(/^[a-z_][a-z0-9_]{0,31}$/, "가산점 id는 영문 소문자나 _로 시작해 32자까지 적습니다."), BonusSchema).default({}),
    intake: IntakeSchema.prefault({}),
    scoring: ScoringSchema.prefault({}),
    modules: z.strictObject({ apply: z.boolean().default(true), submit: z.boolean().default(true), judge: z.boolean().default(true) }).prefault({}),
    /** Add-on id → `{ enabled, ...options }`. Ids and options are checked against the registry by V14. */
    addons: z.record(z.string(), z.looseObject({ enabled: z.boolean().default(false) })).default({}),
    submit: z
      .strictObject({
        team_max_gb: z.number().positive().optional(),
        kinds: z.record(z.string(), z.strictObject({ name: z.string().min(1), max_mb: z.number().positive(), ext: z.array(z.string()).min(1) })).default({}),
        repo_link: z.enum(["required", "optional", "off"]).optional(),
      })
      .optional(),
    /** The privacy notice (design doc 8.3, V7). Strings are shown to applicants as written. */
    privacy: z
      .strictObject({
        purpose: z.string().min(1).optional(),
        /** Every key collected (questions and the login email), plus any descriptive item. */
        items: z.array(z.string().min(1)).default([]),
        retention: z.strictObject({ days_after_event: z.number().int().min(0).optional(), winners_days: z.number().int().min(0).optional() }).optional(),
        refusal: z.string().min(1).optional(),
        /** Public contact; the one place besides site.contact where event.json may hold an email (V23). */
        contact: z.string().min(1).optional(),
        consignment: z.string().min(1).optional(),
        share_contact_on_team_accept: z.boolean().optional(),
      })
      .prefault({}),
    github: z.looseObject({ org: z.string().min(1) }).optional(),
    roster: passthrough.optional(),
    repo: passthrough.optional(),
    reviewers: passthrough.optional(),
    teams: passthrough.optional(),
    app_policy: z.string().optional(),
  })
  .superRefine((config, ctx) => {
    const s = config.scoring;
    if (s.rubrics !== undefined || s.stages !== undefined) {
      const short = [s.criteria.length > 0 && "criteria", s.overrides.length > 0 && "overrides"].filter(Boolean);
      if (short.length > 0 || !s.rubrics || !s.stages) {
        ctx.addIssue({
          code: "custom",
          path: ["scoring"],
          message: short.length > 0
            ? `scoring에 축약형 키(${short.join(", ")})와 단계형 키(rubrics, stages)가 함께 있습니다. 단계형을 쓰려면 위 층에서 온 축약형 키를 null로 지워 주세요(예: scoring.criteria: null).`
            : "단계형 점수에는 scoring.rubrics와 scoring.stages가 모두 있어야 합니다.",
        });
      }
    }
    if (config.kind !== "event") return;
    if (!config.event.id) ctx.addIssue({ code: "custom", path: ["event", "id"], message: "event 파일에는 event.id가 있어야 합니다." });
    if (!config.event.name) ctx.addIssue({ code: "custom", path: ["event", "name"], message: "event 파일에는 event.name이 있어야 합니다." });
  });

/** An event config with every `extends` merged in and defaults applied; what check and build take. */
export type ResolvedConfig = z.output<typeof ResolvedConfigSchema>;

// ── diagnostics ──────────────────────────────────────────────────────────────────────────────

const koreanError = z.locales.ko().localeError;

/** Korean messages, with a plain one for a missing value. */
export const KOREAN_ERRORS: { error: z.core.$ZodErrorMap } = {
  error: (issue) => {
    if (issue.input !== undefined) return koreanError(issue);
    if (issue.code === "invalid_value") return `값이 필요합니다. ${issue.values.map(String).join(", ")} 중 하나를 적어 주세요.`;
    return issue.code === "invalid_type" ? "값이 필요합니다." : koreanError(issue);
  },
};

/** "scoring.criteria[0].max" from ["scoring", "criteria", 0, "max"]. */
export function formatPath(path: readonly PropertyKey[]): string {
  let out = "";
  for (const seg of path) out += typeof seg === "number" ? `[${seg}]` : out === "" ? String(seg) : `.${String(seg)}`;
  return out;
}

/** zod issues as SCHEMA diagnostics. A union is reported through its only branch of the right type. */
export function schemaDiagnostics(issues: readonly z.core.$ZodIssue[], prefix: readonly PropertyKey[] = [], file?: string): Diagnostic[] {
  return issues.flatMap((issue): Diagnostic[] => {
    const path = [...prefix, ...issue.path];
    if (issue.code === "invalid_union") {
      const fitting = issue.errors.filter((branch) => !branch.some((i) => i.code === "invalid_type" && i.path.length === 0));
      if (fitting.length === 1) return schemaDiagnostics(fitting[0]!, path, file);
    }
    const message = issue.code === "invalid_key" ? issue.issues.map((i) => i.message).join(" ") : issue.message;
    return [{ id: "SCHEMA", severity: "error", path: formatPath(path), message: file ? `${file}: ${message}` : message }];
  });
}

/** Validates merged config data; the config is null when anything is wrong. */
export function parseResolved(data: unknown): { config: ResolvedConfig | null; diagnostics: Diagnostic[] } {
  const parsed = ResolvedConfigSchema.safeParse(data, KOREAN_ERRORS);
  return parsed.success ? { config: parsed.data, diagnostics: [] } : { config: null, diagnostics: schemaDiagnostics(parsed.error.issues) };
}
