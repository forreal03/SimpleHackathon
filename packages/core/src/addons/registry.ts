// Modules and add-ons with their dependencies (design doc 9.2).
import { z } from "zod";
import type { ResolvedConfig } from "../config/schema.js";

/** Built-in parts, on by default. */
export type ModuleId = "apply" | "submit" | "judge";

/** `planned` add-ons are listed but cannot be enabled yet; `beta` ones can, with less testing behind them. */
export type AddonStatus = "stable" | "beta" | "planned";

export interface AddonDef {
  id: string;
  /** Korean display name, e.g. "인기투표". */
  name: string;
  /** Modules that must be on, top-level config sections that must exist (e.g. "github"), and add-ons that must be on. */
  requires: { modules: ModuleId[]; config: string[]; addons: string[] };
  /** What turning it on adds (Korean, for check output and the MCP plan). */
  adds: string;
  status: AddonStatus;
  /** Option schema; parsing `{}` gives the defaults. */
  options: z.ZodType;
  /** Options for staff tools only (private repo names, deadline checks): kept out of the public event.json. */
  staffOnly: boolean;
  /** First kit version holding every screen, sheet tab and tool in `adds`; null while it is not in the kit (D99). */
  since: string | null;
}

interface Extra {
  status?: AddonStatus;
  options?: z.ZodType;
  config?: string[];
  addons?: string[];
  staffOnly?: boolean;
  since?: string;
}

function addon(id: string, name: string, modules: ModuleId[], adds: string, extra: Extra = {}): AddonDef {
  const { status = "stable", options = z.strictObject({}), config = [], addons = [], staffOnly = false, since = null } = extra;
  return { id, name, requires: { modules, config, addons }, adds, status, options, staffOnly, since };
}

const ADDONS: readonly AddonDef[] = [
  addon("popular_vote", "인기투표", ["judge"], "투표 페이지, 투표 탭, 점수 변수 votes 등", {
    options: z.strictObject({
      /** Votes each voter casts, at most one per team. */
      votes_per_voter: z.number().int().min(1).default(3),
      /** Whether people may vote for their own team. */
      self_vote: z.boolean().default(false),
    }),
  }),
  addon("team_finder", "팀원 모집 게시판", ["apply"], "게시판 페이지, 게시판·요청 탭"),
  addon("upload", "파일 업로드", ["submit"], "제출 칸의 파일 올리기, 업로드 탭(Drive 파일 권한)"),
  addon("mail", "메일 알림", [], "공지·안내 메일 발송, 메일 기록 탭(메일 발송 권한)"),
  addon("award_show", "시상 화면", ["judge"], "확정 결과를 보여 주는 발표용 화면"),
  addon("public_status", "공개 현황판", ["submit"], "제출·투표 인원만 보이는 현황"),
  addon("github_ops", "GitHub org 운영", [], "MCP의 팀·repo·잠금 도구", {
    config: ["github"],
    staffOnly: true,
    since: "0.3.0",
    options: z.strictObject({
      /** Pause between GitHub writes; at least one second (SPEC 15.3). */
      write_delay_ms: z.number().int().min(1000).default(1000),
      /** Template repo per track id, "owner/repo" (0.1.0 tracks.<key>.template). */
      templates: z.record(z.string(), z.string().regex(/^[\w.-]+\/[\w.-]+$/, "템플릿 저장소는 owner/repo로 적습니다.")).default({}),
    }),
  }),
  addon("integrity_check", "커밋 이력 점검", [], "팀 repo의 커밋 이력 점검 도구", {
    since: "0.3.0",
    addons: ["github_ops"],
    staffOnly: true,
    options: z.strictObject({
      /** Late-push checks after the deadline, for the event and per track id (0.1.0 freeze_enabled). */
      late_push: z.strictObject({ enabled: z.boolean().default(true), tracks: z.record(z.string(), z.boolean()).default({}) }).prefault({}),
      /** Commits from `from` (or any time, when null) until the start count as preparation; null = no preparation period. */
      prep: z.strictObject({ from: z.string().nullable().default(null) }).nullable().default(null),
    }),
  }),
  addon("apps_review", "GitHub 앱 설치 요청 심사", [], "GitHub 앱 설치 요청 심사 도구", { addons: ["github_ops"], staffOnly: true, since: "0.3.0" }),
  addon("rsvp_waitlist", "참석 확정·대기자", ["apply"], "참석 확정 버튼, 대기자 탭", { status: "beta" }),
  addon("checkin", "QR 체크인", ["apply"], "체크인 페이지, 체크인 탭", { status: "beta" }),
  addon("gallery", "작품 갤러리", ["submit"], "작품 갤러리 페이지", { status: "beta" }),
  addon("ranked_judging", "순위형 심사", ["judge"], "심사위원이 순위를 매기는 심사", { status: "planned" }),
  addon("peer_vote", "팀 상호 투표", ["judge"], "팀끼리 투표, 식 변수 peer", { status: "planned" }),
  addon("ai_score_input", "AI 평가 입력", ["judge"], "AI 평가 탭, 식 변수 ai.<key>", { status: "planned" }),
  addon("certificates", "인증서", [], "참가·수상 인증서", { status: "planned" }),
  addon("guardian_consent", "법정대리인 동의", ["apply"], "만 14세 미만 참가자의 법정대리인 동의", { status: "planned" }),
  addon("expo_tables", "엑스포 테이블 배정", ["judge"], "엑스포 심사 테이블 배정", { status: "planned" }),
];

/** Every add-on of design doc 9.2, in table order. Notices and judge assignment are core features, not add-ons. */
export function listAddons(): AddonDef[] {
  return ADDONS.slice();
}

/** The add-on with this id, or undefined for an unknown id. */
export function findAddon(id: string): AddonDef | undefined {
  return ADDONS.find((a) => a.id === id);
}

/** Whether this kit version holds the add-on (D99): its `since` is set and not above `kitVersion` (numeric x.y.z). */
export function addonShipped(id: string, kitVersion: string): boolean {
  const since = findAddon(id)?.since;
  if (!since) return false;
  const num = (v: string) => v.split(/[.-]/).slice(0, 3).map(Number);
  const [a, b] = [num(kitVersion), num(since)];
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

/** The refusal text of design doc 9.1 for an add-on this kit version does not hold. */
export function addonNotShippedMessage(id: string): string {
  const a = findAddon(id);
  const name = a ? `${a.name}(${id})` : id;
  return a?.since ? `${name}은(는) 키트 ${a.since}부터 쓸 수 있습니다.` : `${name}은(는) 이 키트 버전에 아직 들어 있지 않습니다.`;
}

/** Whether an add-on is switched on: off unless `enabled: true` is written (design doc 5.1). */
export function addonEnabled(config: ResolvedConfig, id: string): boolean {
  return Object.hasOwn(config.addons, id) && config.addons[id]!.enabled;
}
