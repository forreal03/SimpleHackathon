// MCP 0.1.0 event.yaml → one v2 event layer (CFG-8, design doc 11.6). 0.1.0 has no event name, form,
// privacy notice or rubric, so the result may not pass check yet; the keys to fill in come back as
// info diagnostics (MIGRATE_TODO).
import YAML from "yaml";
import type { Diagnostic } from "./check.js";

/** A v2 track id (schema.ts ID_RE). */
const TRACK_ID = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

export interface MigrateResult {
  /** The v2 file, or null when the input is not a 0.1.0 event.yaml. */
  yaml: string | null;
  /** The same layer as data (what `yaml` holds), for callers that keep it in memory. */
  data: Record<string, unknown> | null;
  diagnostics: Diagnostic[];
}

const info = (code: string, path: string, message: string): Diagnostic => ({ id: "MIGRATE", code, severity: "info", path, message });
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Converts the text of a 0.1.0 event.yaml (design doc 11.6). Comments are not carried over. */
export function migrateV010(text: string): MigrateResult {
  let src: unknown;
  try {
    src = YAML.parse(text);
  } catch (e) {
    return { yaml: null, data: null, diagnostics: [{ id: "YAML", severity: "error", path: "", message: `YAML 문법 오류입니다. ${(e as Error).message}` }] };
  }
  if (!isRecord(src) || Object.hasOwn(src, "schema") || typeof src.event_id !== "string") {
    return { yaml: null, data: null, diagnostics: [{ id: "SCHEMA", severity: "error", path: "", message: "MCP 0.1.0 형식의 event.yaml이 아닙니다(event_id가 있고 schema가 없어야 합니다)." }] };
  }
  const out: Record<string, unknown> = { schema: 2, kind: "event" };
  const diagnostics: Diagnostic[] = [];
  // event.name is required to load the layer; the id stands in until staff write the real name.
  const event: Record<string, unknown> = { id: src.event_id, name: src.event_id };
  if (typeof src.timezone === "string") event.timezone = src.timezone;
  out.event = event;
  diagnostics.push(info("MIGRATE_TODO", "event.name", "대회 이름(event.name)을 적어 주세요. 0.1.0 설정에는 없어 대회 id를 임시로 넣었습니다."));

  const githubOps: Record<string, unknown> = { enabled: true };
  const integrity: Record<string, unknown> = { enabled: true };
  const addons: Record<string, unknown> = { github_ops: githubOps, integrity_check: integrity };
  if (typeof src.write_delay_ms === "number") {
    if (src.write_delay_ms < 1000) diagnostics.push({ id: "MIGRATE", code: "WRITE_DELAY_RAISED", severity: "warning", path: "addons.github_ops.write_delay_ms", message: `write_delay_ms ${src.write_delay_ms}을 1000으로 올렸습니다. GitHub 쓰기 사이는 1초 이상이어야 합니다.` });
    githubOps.write_delay_ms = Math.max(1000, src.write_delay_ms);
  }
  for (const key of ["github", "repo", "reviewers", "app_policy"] as const) if (src[key] !== undefined) out[key] = src[key];
  if (src.app_policy !== undefined) addons.apps_review = { enabled: true };
  if (src.roster !== undefined) {
    out.roster = src.roster;
    diagnostics.push(info("ROSTER_MCP_ONLY", "roster", "roster는 0.4.0에서 대회 시트로 옮겨 갑니다(BE-3). 그때까지 팀·저장소 도구가 이 값을 읽습니다."));
  }

  const size = isRecord(src.teams) && Array.isArray(src.teams.size) && src.teams.size.length === 2 ? { min: src.teams.size[0], max: src.teams.size[1] } : null;
  const freezeOff = "v2에서는 마감 전 공개 전환 막기를 끌 수 없어, 마감 전에는 저장소를 공개로 바꿀 수 없습니다.";
  const tracks: Record<string, unknown> = {};
  const templates: Record<string, string> = {};
  const latePushTracks: Record<string, boolean> = {};
  if (isRecord(src.tracks)) {
    let order = 1;
    for (const [key, raw] of Object.entries(src.tracks)) {
      if (!isRecord(raw)) continue;
      const short = typeof raw.id === "string" ? raw.id : "";
      const lower = short.toLowerCase();
      const id = TRACK_ID.test(key) ? key : TRACK_ID.test(lower) ? lower : `track_${lower}`;
      if (Object.hasOwn(tracks, id)) {
        return { yaml: null, data: null, diagnostics: [...diagnostics, { id: "SCHEMA", severity: "error", path: `tracks.${key}`, message: `트랙 ${key}의 v2 id ${id}가 다른 트랙과 겹칩니다. 0.1.0 설정의 트랙 key나 id를 고친 뒤 다시 변환해 주세요.` }] };
      }
      const aliases = Array.isArray(raw.aliases) ? [...(raw.aliases as unknown[])] : [];
      if (id !== key && !aliases.includes(key)) aliases.unshift(key);
      const track: Record<string, unknown> = { name: key, order: order++ };
      if (short) track.id = short;
      if (aliases.length > 0) track.aliases = aliases;
      if (Array.isArray(raw.teams)) track.teams = raw.teams;
      if (typeof raw.freeze_at === "string") track.submit_deadline = raw.freeze_at;
      if (size) track.team_size = size;
      if (typeof raw.template === "string") templates[id] = raw.template;
      if (typeof raw.freeze_enabled === "boolean") {
        latePushTracks[id] = raw.freeze_enabled;
        if (!raw.freeze_enabled) diagnostics.push(info("FREEZE_ALWAYS_ON", `tracks.${id}`, freezeOff));
      }
      tracks[id] = track;
    }
  }
  if (Object.keys(tracks).length > 0) out.tracks = tracks;
  if (Object.keys(templates).length > 0) githubOps.templates = templates;

  const schedule = isRecord(src.schedule) ? src.schedule : {};
  const main: Record<string, unknown> = {};
  if (typeof schedule.start_at === "string") main.start = schedule.start_at;
  if (typeof schedule.freeze_at === "string") main.submit_deadline = schedule.freeze_at;
  if (Object.keys(main).length > 0) out.schedule = { main };
  const latePush: Record<string, unknown> = {};
  if (typeof schedule.freeze_enabled === "boolean") {
    latePush.enabled = schedule.freeze_enabled;
    if (!schedule.freeze_enabled) diagnostics.push(info("FREEZE_ALWAYS_ON", "schedule", freezeOff));
  }
  if (Object.keys(latePushTracks).length > 0) latePush.tracks = latePushTracks;
  if (Object.keys(latePush).length > 0) integrity.late_push = latePush;
  if (schedule.prep_enabled === true) integrity.prep = { from: typeof schedule.prep_from === "string" ? schedule.prep_from : null };
  out.addons = addons;

  for (const [path, what] of [
    ["intake.fields", "신청서 질문(intake.fields)"],
    ["privacy", "개인정보 고지(privacy: purpose, items, retention, refusal, contact)"],
    ["scoring.criteria", "심사 기준(scoring.criteria)"],
  ] as const) {
    diagnostics.push(info("MIGRATE_TODO", path, `${what}을 적어 주세요. 0.1.0 설정에는 없습니다.`));
  }
  return { yaml: YAML.stringify(out, { lineWidth: 0 }), data: out, diagnostics };
}
