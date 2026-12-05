// backend_plan (SPEC 8.4–8.5, 12.1, PROV-2, PROV-6, PROV-7, ADD-5, D99): make, upgrade or roll back the event's
// Apps Script backend. The plan is worked out from events/<id>/binding.json, which each step updates as it finishes,
// so an apply that stopped (an error, or the 240-second tool call limit, MCP-4) continues where it was: plan_apply
// recomputes and the remaining steps are exactly what is left.
import { addonNotShippedMessage, addonShipped } from "@simple-hackathon/core";
import { VERSION } from "../server.js";
import { loadV2Event } from "../event/source.js";
import type { EventCtx } from "../event/plan.js";
import { UserError } from "../lib/util.js";
import { healthAfter } from "../google/backend-client.js";
import { runsCode } from "../google/doctor.js";
import { readBinding, writeBinding, type Binding } from "../google/binding.js";
import { runClasp, type ClaspRunner } from "../google/clasp.js";
import { createProject, createVersion, deploy, kitCode, pushCode, scopedAddons, VERSION_LIMIT, VERSION_WARN, type KitCode } from "../google/deploy.js";
import { PASTE_PATH, TIER0_TEMPLATE_URL } from "../google/preflight.js";
import { unknownOp, type Change, type PlanKind } from "./engine.js";

export type BackendAction = "create" | "upgrade" | "addons" | "rollback";
export interface BackendInput {
  action: BackendAction;
  version?: number;
}
type Op = "project" | "push" | "version" | "deploy" | "rollback" | "health";

/** The event context, plus the clasp runner and kit code (tests give fakes; the server uses npx and dist/). */
export type BackendCtx = EventCtx & { clasp?: ClaspRunner; code?: (addons: string[]) => KitCode; started?: number; wait?: (ms: number) => Promise<void> };

/** Stops starting new steps after this long, so one apply stays inside a 240-second tool call (MCP-4). */
const APPLY_BUDGET_MS = 200_000;
/** The health step waits for a deployment switching versions (SPEC 8.5) only until this long after the start. */
const HEALTH_UNTIL_MS = 225_000;

/** Add-ons the event turns on: refused when this kit does not ship them (D99), else the ones adding scopes. */
export function addonsOf(event: string): string[] {
  const config = loadV2Event(event).config;
  if (!config) throw new UserError(`events/${event}/event.yaml does not load as a v2 config; fix it first (event_get lists the errors).`);
  const on = Object.entries(config.addons ?? {}).filter(([, v]) => (v as { enabled?: boolean })?.enabled === true).map(([id]) => id);
  const missing = on.filter((id) => !addonShipped(id, VERSION));
  if (missing.length) {
    const votes = missing.includes("popular_vote") ? ' popular_vote also feeds votes and avg_votes to scoring.formula, so take those terms out too (for example formula: "judge").' : "";
    throw new UserError(`This kit version (${VERSION}) does not have the add-on(s) ${missing.join(", ")} (${missing.map(addonNotShippedMessage).join(" ")}), so the backend is not deployed with them (D99). To deploy now, set addons.<id>.enabled: false in events/${event}/event.yaml (event_plan can do it with approval).${votes} Or wait for a kit version that has them.`);
  }
  return scopedAddons(on);
}

const codeFor = (ctx: BackendCtx, event: string) => (ctx.code ?? ((addons: string[]) => kitCode(VERSION, addons)))(addonsOf(event));
const change = (op: Op, target: string, summary: string, params: Record<string, unknown> = {}): Change<Op> => ({ op, target, summary, params });
const latestFor = (b: Binding | null, sha: string) => [...(b?.versions ?? [])].reverse().find((v) => v.code_sha256 === sha);

function upgradeSteps(b: Binding | null, code: KitCode, label: string): Change<Op>[] {
  const out: Change<Op>[] = [];
  if (b?.code_sha256 !== code.sha256) out.push(change("push", "code", `${label} 백엔드 코드 넣기(키트 ${code.kit}, 파일 ${code.files.length}개, sha256 대조)`, { sha256: code.sha256 }));
  if (!latestFor(b, code.sha256)) out.push(change("version", "version", "Apps Script 버전 만들기", { sha256: code.sha256 }));
  const deployed = b?.versions?.find((v) => v.number === b.deployed_version);
  if (!b?.deployment_id || deployed?.code_sha256 !== code.sha256) {
    out.push(change("deploy", "deployment", b?.deployment_id ? "같은 배포 ID를 새 버전으로 갱신(웹 앱 주소 유지)" : "웹 앱으로 배포(실행: 나, 액세스: 모든 사용자)", { sha256: code.sha256 }));
  }
  return out;
}

function steps(ctx: BackendCtx, input: BackendInput): { changes: Change<Op>[]; warnings: string[]; info: Record<string, unknown> } {
  const event = ctx.ev.id;
  const b = readBinding(event);
  const warnings: string[] = [];
  const info: Record<string, unknown> = { tier: b?.provisioning_mode ?? "tier1", web_app_url: b?.web_app_url ?? null, versions: b?.versions?.length ?? 0 };
  let changes: Change<Op>[];
  if (input.action === "rollback") {
    if (!b?.deployment_id) throw new UserError("The event's backend has no deployment to roll back.");
    const to = b.versions?.find((v) => v.number === input.version);
    if (!input.version || !to) throw new UserError(`Pick a version to roll back to: ${(b.versions ?? []).map((v) => `${v.number} (kit ${v.kit})`).join(", ") || "none recorded"}.`);
    changes = b.deployed_version === to.number ? [] : [change("rollback", "deployment", `배포를 버전 ${to.number}(키트 ${to.kit})로 되돌리기(웹 앱 주소 유지)`, { version: to.number })];
    info.rollback_to = { version: to.number, kit: to.kit };
  } else {
    const code = codeFor(ctx, event);
    info.code = { kit: code.kit, sha256: code.sha256, files: code.files_sha256 };
    if (input.action === "create") {
      // A create that stopped before its health check continues; a finished one is upgraded instead.
      if (b?.deployment_id && !b.pending_health) throw new UserError("The event already has a backend. Use action upgrade (or addons) to change it.");
      changes = [...(b?.script_id ? [] : [change("project", "project", `대회 시트와 묶인 Apps Script 프로젝트 만들기(clasp, 처음에는 약 263 MB 내려받기)`)]), ...upgradeSteps(b, code, "")];
    } else {
      if (!b?.script_id) throw new UserError("The event has no backend yet. Use backend_plan action create first.");
      changes = upgradeSteps(b, code, input.action === "addons" ? "add-on 조합에 맞춘" : "새");
      const added = code.scopes.filter((s) => !(b.scopes ?? []).includes(s));
      const removed = (b.scopes ?? []).filter((s) => !code.scopes.includes(s));
      info.scopes = { added, removed };
      if (added.length && changes.length) warnings.push(`높은 영향: 권한이 늘어(${added.join(", ")}) 배포 뒤 시트 메뉴 SimpleHackathon › 연결로 다시 승인해야 합니다. 승인 전에는 참가자 요청이 실패합니다.`);
      if (b.provisioning_mode === "tier0" && changes.length) warnings.push("Tier 0 백엔드를 clasp로 올립니다(Tier 1로 승격). clasp에 로그인한 계정이 이 시트의 소유자여야 합니다.");
    }
  }
  const count = b?.versions?.length ?? 0;
  if (changes.some((c) => c.op === "version") && count >= VERSION_WARN) warnings.push(`버전이 ${count}개입니다. 프로젝트당 ${VERSION_LIMIT}개가 상한이고 지울 수 없습니다.`);
  if (changes.length || b?.pending_health) changes.push(change("health", "health", "로그인 없이 health 확인(승인 전이면 승인 안내)"));
  return { changes, warnings, info };
}

export const backendPlan: PlanKind<BackendInput, Op, BackendCtx> = {
  kind: "backend",
  codePrefix: "BACKEND",
  async compute(ctx, input) {
    return steps(ctx, input);
  },
  async execute(ctx, c, scratch) {
    const started = (scratch.get("started") as number | undefined) ?? Date.now();
    scratch.set("started", started);
    if (c.op !== "health" && Date.now() - started > APPLY_BUDGET_MS) throw new UserError("Stopped before the tool call time limit; call plan_apply again with the same plan to continue.");
    const event = ctx.ev.id;
    const s = { event, clasp: ctx.clasp ?? runClasp, code: c.op === "rollback" || c.op === "health" ? (null as never) : codeFor(ctx, event) };
    switch (c.op) {
      case "project":
        return createProject(s);
      case "push":
        return pushCode(s);
      case "version":
        return createVersion(s);
      case "deploy":
        return deploy(s, latestFor(readBinding(event), s.code.sha256)!.number);
      case "rollback":
        return deploy({ ...s, code: { kit: readBinding(event)!.versions!.find((v) => v.number === c.params.version)!.kit } as KitCode }, c.params.version as number);
      case "health":
        return checkHealth(ctx, event, started + HEALTH_UNTIL_MS);
      default:
        return unknownOp(c.op);
    }
  },
};

/** The anonymous health check after a deployment (PROV-4); it tells what to do next instead of failing on approval. */
async function checkHealth(ctx: BackendCtx, event: string, until: number): Promise<string> {
  const b = readBinding(event);
  if (!b?.web_app_url) return "No web app address to check yet; give it in setup_wizard action google.";
  // After an update the old version answers some requests for about two minutes: wait for this kit's code (SPEC 8.5).
  const code = (() => {
    try {
      return codeFor(ctx, event);
    } catch {
      return null;
    }
  })();
  const ours = !!code && b.versions?.find((v) => v.number === b.deployed_version)?.code_sha256 === code.sha256;
  const { reply: r, stale, switching } = await healthAfter(b.web_app_url, (h) => !ours || runsCode(h, code!), b.deployed_at, { until, wait: ctx.wait });
  if (r.kind === "login") throw new UserError('The web app asks for a Google sign-in, so its access is not "Anyone" (U3). In the editor set Deploy › Manage deployments › Who has access to Anyone, then apply again.');
  writeBinding(event, { pending_health: false });
  if (r.kind === "unauthorized") return "Not approved yet: in the sheet run SimpleHackathon › 연결, allow access, then enter the code with setup_wizard action google.";
  if (r.kind === "other") return `The web app answered something else (HTTP ${r.status}: ${r.excerpt}); doctor section backend checks again.`;
  const served = !stale ? "" : switching ? ", the old version still answers some requests (doctor section backend checks again in a minute)" : ", code DIFFERS from the deployed version";
  return `Health answered: kit ${String(r.data.kit)}, script ${r.data.script_id === b.script_id ? "matches" : "DIFFERS"}${served}, missing scopes ${JSON.stringify(r.data.missing_scopes)}.`;
}

/** Tier 0 has nothing for clasp to do: the steps, the template (or the paste-in path) and the connection code. */
export function tier0Guide(event: string) {
  if (readBinding(event)?.deployment_id) throw new UserError("The event already has a backend. Use action upgrade (or addons) to change it.");
  addonsOf(event);
  return {
    kind: "backend",
    tier: 0,
    plan_id: null,
    template: { url: TIER0_TEMPLATE_URL, published: !!TIER0_TEMPLATE_URL },
    steps: [
      TIER0_TEMPLATE_URL
        ? `Open ${TIER0_TEMPLATE_URL} and make a copy, then in the copy's Extensions › Apps Script choose Deploy › New deployment › Web app (Execute as: Me, Who has access: Anyone).`
        : `The kit's template sheet is not published yet. ${PASTE_PATH}`,
      "In the sheet run SimpleHackathon › 연결 and allow access; a 10-minute connection code appears.",
      `Call setup_wizard action google with event ${event}; on its page give the web app address (ends in /exec) and the code.`,
      "Then doctor section backend checks health and the code's sha256.",
    ],
    next: "Tell the operator these steps; nothing is applied by this plan.",
  };
}
