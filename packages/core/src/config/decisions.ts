// Decision patches (SPEC 10.3, 10.4): what Claude extracts from meeting notes, plans and budgets, checked here and
// turned into edits of the event layer (event.yaml). The roster side (teams, staff) is only checked until the
// event sheet exists (SPEC 17, M3).
import YAML from "yaml";
import { z } from "zod";
import type { ResolvedConfig } from "./schema.js";

const Evidence = z.strictObject({
  // Where (e.g. "3. 팀 편성 > 표 1") and the exact words. No .describe(): the schema repeats Evidence seven times and
  // MCP-7 counts every copy, so the tool guide and the import_decisions prompt say it once.
  locator: z.string().min(1).max(200),
  quote: z.string().min(1).max(1000),
});
const Person = z.union([
  z.strictObject({ email: z.string().email().max(254), role: z.enum(["leader", "member"]).optional() }),
  z.strictObject({ application_id: z.string().min(1).max(64), role: z.enum(["leader", "member"]).optional() }),
]);
const Id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/);

export const DecisionPatchSchema = z.strictObject({
  source: z.strictObject({ file: z.string().min(1).max(300), kind: z.enum(["meeting_notes", "plan", "budget", "other"]) }),
  decisions: z.strictObject({
    teams: z.array(z.strictObject({ team: z.strictObject({ no: z.union([z.number().int().min(0), z.string().max(16)]) }), track: Id, members: z.array(Person).min(1).max(20), evidence: Evidence })).max(500).default([]),
    staff: z
      .array(
        z.strictObject({
          email: z.string().email().max(254),
          role: z.enum(["judge", "mentor", "staff"], { error: "staff의 role은 judge, mentor, staff 가운데 하나입니다. 운영자 추가는 시트 메뉴의 \"운영자 추가\"로만 합니다(SPEC 10.5)." }),
          tracks: z.array(Id).max(20).optional(),
          evidence: Evidence,
        }),
      )
      .max(200)
      .default([]),
    prizes: z
      .array(z.strictObject({ scope: z.strictObject({ track: Id, division: Id.optional() }), place: z.number().int().min(1), count: z.number().int().min(1).default(1), amount: z.number().min(0).optional(), evidence: Evidence }))
      .max(100)
      .default([]),
    schedule: z.array(z.strictObject({ key: z.string().regex(/^[a-z_]+(\.[a-z_]+){0,2}$/), at: z.string().min(1).max(40), evidence: Evidence })).max(100).default([]),
    rules: z.array(z.strictObject({ path: z.string().min(1).max(120), value: z.unknown(), evidence: Evidence })).max(100).default([]),
    content: z.array(z.strictObject({ path: z.string().min(1).max(60), op: z.enum(["set", "add"]).default("set"), value: z.unknown(), evidence: Evidence })).max(100).default([]),
  }),
  budget_total: z.strictObject({ amount: z.number().min(0), evidence: Evidence }).optional(),
  unresolved: z.array(z.strictObject({ topic: z.string().min(1).max(200), note: z.string().max(500).optional() })).max(50).default([]),
  skipped: z.strictObject({ count: z.number().int().min(0), examples: z.array(z.string().max(100)).max(10).default([]) }).optional(),
});
export type DecisionPatch = z.infer<typeof DecisionPatchSchema>;

/** JSON Schema of the patch (resource hackathon://schema/decision-patch, DEC-10). */
export function decisionPatchJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(DecisionPatchSchema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
}

/**
 * Paths a `rules` decision may set (SPEC 10.4). Everything else is refused: locked keys, GitHub permission policy,
 * backend bindings, modules, privacy terms other than retention, and the roster.
 */
const RULE_PATHS = [
  /^tracks\.[A-Za-z][\w-]*\.(name|unit|divisions|division_mode|division_as_of|team_size(\.(min|max))?)$/,
  /^divisions(\.[A-Za-z][\w-]*(\..+)?)?$/,
  /^bonuses(\.[A-Za-z][\w-]*(\..+)?)?$/,
  /^intake\.eligibility(\..+)?$/,
  /^scoring(\..+)?$/,
  /^prizes$/,
  /^prize_policy(\..+)?$/,
  /^schedule\.[a-z_]+(\.[a-z_]+){0,2}$/,
  /^addons\.[a-z_]+(\.[a-z_]+)?$/,
  /^privacy\.retention(\..+)?$/,
];
/**
 * Site text and the public contact (SPEC 10.4, 2026-11-18), by where the config holds them now: org.contact is
 * site.contact until the config has an org block. site.about and site.faq have no place in the config yet (the
 * site pages come in M3), so they are refused with that reason. Lists take op add.
 */
const CONTENT_PATHS: Record<string, string | null> = { "site.tagline": "site.tagline", "site.links": "site.links", "org.contact": "site.contact", "site.about": null, "site.faq": null };
const CONTENT_LISTS = new Set(["site.faq", "site.links"]);

export function rulePathAllowed(p: string): boolean {
  return RULE_PATHS.some((re) => re.test(p)) && !p.split(".").some((s) => s === "__proto__" || s === "constructor" || s === "prototype");
}

export interface DecisionEdit {
  /** Which decision, e.g. "rules[2]". */
  ref: string;
  path: string;
  value: unknown;
  /** Turning an add-on on: confirmed in the high-impact section (DEC-7, ADD-3). */
  high_impact?: string;
}

export interface DecisionsApplied {
  text: string;
  edits: DecisionEdit[];
  refused: { ref: string; path: string; reason: string }[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
type Row = { place: number; teams: number; amount?: number; label?: string };

/** The prize decision as an edit: a track prize table row, or the count and amount of a prize entity. */
function prizeEdit(cfg: ResolvedConfig, doc: YAML.Document, p: DecisionPatch["decisions"]["prizes"][number], ref: string, earlier: DecisionEdit[]): DecisionEdit | string {
  const track = cfg.tracks[p.scope.track];
  if (!track) return `트랙 "${p.scope.track}"이(가) 설정에 없습니다.`;
  const division = p.scope.division ?? null;
  if (division !== null && !track.divisions.includes(division)) return `트랙 "${p.scope.track}"에 부문 "${division}"이(가) 없습니다.`;
  const entity = cfg.prizes.findIndex((e) => isRecord(e.scope) && e.scope.track === p.scope.track && (e.scope.division ?? null) === division && e.place === p.place);
  if (entity >= 0) {
    const id = cfg.prizes[entity]!.id;
    const value = { id, count: p.count, ...(p.amount !== undefined ? { amount: p.amount } : {}) };
    const own = doc.get("prizes");
    if (own === undefined) return { ref, path: "prizes", value: { update: [value] } };
    const list = YAML.isSeq(own) ? own : YAML.isMap(own) && YAML.isSeq(own.get("update")) ? (own.get("update") as YAML.YAMLSeq) : null;
    const where = YAML.isSeq(own) ? "prizes" : "prizes.update";
    const i = list ? list.items.findIndex((item) => YAML.isMap(item) && item.get("id") === id) : -1;
    if (list && i >= 0) return { ref, path: `${where}.${i}`, value: { ...(list.toJSON()[i] as object), ...value } };
    if (list && where === "prizes.update") return { ref, path: `${where}.${list.items.length}`, value };
    return `상 "${id}"은(는) event.yaml의 prizes를 직접 고쳐 주세요(이 파일의 prizes 모양을 바꾸지 않으려고 건너뜁니다).`;
  }
  const table = track.prizes;
  if (!Array.isArray(table) && division === null) return `트랙 "${p.scope.track}"의 상금표는 부문별이라 scope.division을 적어야 합니다.`;
  if (Array.isArray(table) && division !== null && table.length > 0) return `트랙 "${p.scope.track}"의 상금표는 부문을 나누지 않습니다. scope.division을 빼 주세요.`;
  const path = `tracks.${p.scope.track}.prizes${division !== null ? `.${division}` : ""}`;
  const rows = (earlier.findLast((e) => e.path === path)?.value ?? (Array.isArray(table) ? table : (table[division!] ?? []))) as Row[];
  const next = rows.filter((r) => r.place !== p.place).concat({ ...rows.find((r) => r.place === p.place), place: p.place, teams: p.count, ...(p.amount !== undefined ? { amount: p.amount } : {}) });
  next.sort((a, b) => a.place - b.place);
  return { ref, path, value: next };
}

/**
 * Applies the config side of a patch (rules, schedule, prizes, content) to the event layer's YAML text, keeping its
 * comments. `cfg` is the resolved config now. Refused decisions are listed and change nothing.
 */
export function applyDecisions(eventText: string, cfg: ResolvedConfig, d: Pick<DecisionPatch["decisions"], "rules" | "schedule" | "prizes" | "content">): DecisionsApplied {
  const doc = YAML.parseDocument(eventText);
  const edits: DecisionEdit[] = [];
  const refused: DecisionsApplied["refused"] = [];
  // Each edit goes into the document at once, so a later decision on the same place builds on it.
  const put = (e: DecisionEdit) => {
    edits.push(e);
    setEdit(doc, e);
  };
  d.rules.forEach((r, i) => {
    const ref = `rules[${i}]`;
    if (!rulePathAllowed(r.path)) return refused.push({ ref, path: r.path, reason: "회의록으로 바꿀 수 있는 경로가 아닙니다(SPEC 10.4)." });
    const addon = r.path.match(/^addons\.([a-z_]+)(\.enabled)?$/);
    const on = addon && (addon[2] ? r.value === true : isRecord(r.value) && r.value.enabled === true);
    put({ ref, path: r.path, value: r.value, ...(on ? { high_impact: `add-on ${addon[1]} 켜기` } : {}) });
  });
  d.schedule.forEach((s, i) => put({ ref: `schedule[${i}]`, path: `schedule.${s.key}`, value: s.at }));
  d.prizes.forEach((p, i) => {
    const e = prizeEdit(cfg, doc, p, `prizes[${i}]`, edits);
    if (typeof e === "string") refused.push({ ref: `prizes[${i}]`, path: "prizes", reason: e });
    else put(e);
  });
  d.content.forEach((c, i) => {
    const ref = `content[${i}]`;
    const at = Object.hasOwn(CONTENT_PATHS, c.path) ? CONTENT_PATHS[c.path] : undefined;
    if (at === undefined) return refused.push({ ref, path: c.path, reason: `사이트 문구 경로는 ${Object.keys(CONTENT_PATHS).join(", ")}입니다.` });
    if (at === null) return refused.push({ ref, path: c.path, reason: "지금 설정에는 이 문구의 자리가 없어 사이트를 만드는 M3에서 반영합니다." });
    if (c.op === "add" && !CONTENT_LISTS.has(c.path)) return refused.push({ ref, path: c.path, reason: "op add는 site.faq와 site.links에만 씁니다." });
    if (c.op === "add") {
      const [section, key] = at.split(".") as [string, string];
      const now = (cfg as unknown as Record<string, Record<string, unknown>>)[section]?.[key];
      const earlier = edits.filter((e) => e.path === at).at(-1)?.value;
      put({ ref, path: at, value: [...((earlier ?? now ?? []) as unknown[]), c.value] });
    } else put({ ref, path: at, value: c.value });
  });
  return { text: doc.toString(), edits, refused };
}

function setEdit(doc: YAML.Document, e: Pick<DecisionEdit, "path" | "value">) {
  doc.setIn(e.path.split(".").map((s) => (/^\d+$/.test(s) ? Number(s) : s)), doc.createNode(e.value));
}

/** The same edits again, in order, on the text they were made for (plan_apply writes event.yaml with it). */
export function editYaml(text: string, edits: readonly Pick<DecisionEdit, "path" | "value">[]): string {
  const doc = YAML.parseDocument(text);
  for (const e of edits) setEdit(doc, e);
  return doc.toString();
}

/** Prize money as the config pays it: each winning team gets `amount` (D114), track tables and prize entities. */
export function prizeTotal(cfg: ResolvedConfig): number {
  let total = 0;
  for (const t of Object.values(cfg.tracks)) {
    const tables = Array.isArray(t.prizes) ? [t.prizes] : Object.values(t.prizes);
    for (const rows of tables) for (const r of rows) total += (r.amount ?? 0) * r.teams;
  }
  for (const p of cfg.prizes) total += (p.amount ?? 0) * p.count;
  return total;
}

/** Roster-side checks while the event sheet does not exist (SPEC 17, M3): tracks, one team per person, team size. */
export function checkRosterDecisions(cfg: ResolvedConfig, d: Pick<DecisionPatch["decisions"], "teams" | "staff">): string[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  d.teams.forEach((t, i) => {
    const track = cfg.tracks[t.track];
    if (!track) problems.push(`teams[${i}]: 트랙 "${t.track}"이(가) 설정에 없습니다.`);
    const size = track?.team_size;
    if (size && (t.members.length < size.min || t.members.length > size.max)) problems.push(`teams[${i}]: 팀원 ${t.members.length}명은 트랙의 팀 인원 ${size.min}–${size.max}명 밖입니다.`);
    if (t.members.filter((m) => m.role === "leader").length > 1) problems.push(`teams[${i}]: 조장이 두 명 이상입니다.`);
    for (const m of t.members) {
      const who = "email" in m ? m.email.toLowerCase() : `id:${m.application_id}`;
      const other = seen.get(who);
      if (other !== undefined && other !== String(t.team.no)) problems.push(`teams[${i}]: 한 사람이 팀 ${other}과(와) 팀 ${t.team.no}에 함께 있습니다(1인 1팀).`);
      seen.set(who, String(t.team.no));
    }
  });
  d.staff.forEach((s, i) => {
    for (const t of s.tracks ?? []) if (!cfg.tracks[t]) problems.push(`staff[${i}]: 트랙 "${t}"이(가) 설정에 없습니다.`);
  });
  return problems;
}
