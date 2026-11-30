/**
 * Renders the status tool (0.2.0 status_report) as one self-contained HTML file (no scripts, no external requests),
 * so operators can open or share a read-only dashboard without running a web server.
 * Every value that a participant can influence is escaped; only github.com URLs become links.
 */

interface HtmlTeam {
  team_no: string;
  track: string | null;
  deadline: string | null;
  team: string | null;
  members: string[];
  maintainers: string[];
  repo: string | null;
  repo_url: string | null;
  visibility: string | null;
  archived: boolean;
  team_permission: string | null;
  leader_access: { login: string; permission: string }[];
  locked: boolean;
  last_push_at: string | null;
  submission_tag: boolean;
  issues: string[];
}

interface HtmlIssue {
  kind: string;
  team_no: string | null;
  logins: string[];
  repo: string | null;
  permission?: string;
  teams?: string[];
  message: string;
}

interface HtmlNext {
  kind: string;
  message: string;
  tool: string | null;
  track?: string;
  deadline?: string | null;
  count?: number;
  minutes_left?: number;
  apps?: string[];
}

export interface HtmlReport {
  event: string;
  org: string;
  generated_at: string;
  schedule: { timezone: string; start_at: string | null; reviewers_expire_at?: string | null };
  summary?: { teams: number; teams_ok: number; leaders_ok: number; repos: number; repos_locked: number; issues: number; apps: number; reviewers: number; pending_invitations: number };
  tracks: { track: string; deadline: string | null; minutes_to_deadline?: number | null; phase: string; repos: number; locked: number; tagged: number }[];
  teams: HtmlTeam[];
  issues: HtmlIssue[];
  pending_invitations: string[];
  apps: Record<string, unknown>[];
  app_requests: { total: number; without_decision: string[] };
  reviewers: { active: number; mentors: number; judges: number };
  recent_plans: { id: string; kind: string; created_at: string; status: string; changes: number; done: number }[];
  next: HtmlNext[];
}

const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const at = (l: string) => `@${esc(l)}`;
const code = (v: unknown) => `<code>${esc(v)}</code>`;

/** Only github.com links are rendered as links. */
const link = (url: string | null, label: string) => (url && /^https:\/\/github\.com\//.test(url) ? `<a href="${esc(url)}">${esc(label)}</a>` : esc(label));

function when(iso: string | null | undefined, tz: string): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("ko-KR", { timeZone: tz, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
  } catch {
    return esc(iso);
  }
}

function duration(minutes: number): string {
  const m = Math.abs(minutes);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  return [d ? `${d}일` : "", h ? `${h}시간` : "", !d && mm ? `${mm}분` : ""].filter(Boolean).join(" ") || "0분";
}

const PERM: Record<string, string> = { none: "없음", pull: "읽기(pull)", triage: "triage", push: "쓰기(push)", maintain: "maintain", admin: "admin" };
const perm = (p: string | null | undefined) => esc(PERM[p ?? "none"] ?? p);
const PHASE: Record<string, string> = { before_start: "시작 전", running: "진행 중", after_deadline: "마감 후" };
const PLAN_KIND: Record<string, string> = { freeze: "마감 잠금", visibility: "공개 전환", teams: "팀 구성", repos: "repo 설정", org_settings: "org 설정", reviewers: "심사위원 권한", team_move: "팀 이동", close: "대회 종료" };
const PLAN_STATUS: Record<string, string> = { pending: "확인 대기", expired: "만료(적용 안 됨)", partial: "일부만 적용", done: "적용 완료" };
const TIER: Record<string, string> = { allow: "allow · 읽기만", review1: "review1 · 운영진 1명 승인", review2: "review2 · 운영진 2명 승인", reject: "reject · 승인 불가", self: "이 서버" };

const ISSUE_LABEL: Record<string, string> = {
  no_maintainer: "조장 미지정",
  several_maintainers: "maintainer 여러 명",
  leader_without_repo_access: "조장 repo 권한 부족",
  team_without_repo: "repo 없음",
  repo_without_team: "팀 없음",
  team_lacks_repo_access: "팀 repo 권한 없음",
  empty_team: "팀원 없음",
  in_several_teams: "두 팀 소속",
};

/** What / why / how, in Korean, from the structured issue. */
function explainIssue(i: HtmlIssue, team: HtmlTeam | undefined): { title: string; what: string; why: string; fix: string } {
  const t = i.team_no ? `${esc(i.team_no)}팀` : "";
  const repo = i.repo ? code(i.repo) : "repo";
  switch (i.kind) {
    case "no_maintainer":
      return {
        title: `${t}: 조장이 GitHub에 지정돼 있지 않아요`,
        what: `팀원 ${team?.members.length ?? 0}명이 있지만 팀 maintainer가 아무도 없어요.`,
        why: "조장이 팀원 관리나 repo 설정을 할 수 없어요. 조장이 이메일 초대로 들어오면 GitHub이 어떤 계정으로 수락했는지 알려 주지 않아서 자주 생겨요.",
        fix: `조장의 GitHub 아이디를 확인해서 시트에 넣고 ${code("teams_plan")} → ${code("repos_plan")}을 다시 돌리거나, 그 사람을 팀 maintainer로 바꾸고 ${repo}에 maintain 권한을 주세요.`,
      };
    case "several_maintainers":
      return {
        title: `${t}: maintainer가 ${i.logins.length}명이에요`,
        what: `${i.logins.map(at).join(", ")}가 모두 팀 maintainer예요.`,
        why: "maintainer는 누구나 팀원을 넣고 뺄 수 있어서, 조장이 아닌 사람도 팀 구성을 바꿀 수 있어요.",
        fix: "조장 한 명만 maintainer로 남기고 나머지는 일반 팀원으로 바꾸세요. 시트가 맞으면 teams_plan이 그렇게 맞춰 줘요.",
      };
    case "leader_without_repo_access":
      return {
        title: `${t}: 조장 ${at(i.logins[0] ?? "")}의 repo 권한이 부족해요`,
        what: `팀 maintainer인데 ${repo}에 직접 받은 권한이 ${perm(i.permission)}이에요. 다른 조장들은 maintain이에요.`,
        why: `지금은 팀 권한(${perm(team?.team_permission)})만 있어서 다른 조장처럼 repo 설정을 바꿀 수 없어요.`,
        fix: `조장이 맞으면 ${repo}에 maintain 권한을 주세요(시트에 조장으로 있으면 ${code("repos_plan")}이 해 줘요). 조장이 아니면 일반 팀원으로 바꾸세요.`,
      };
    case "team_without_repo":
      return {
        title: `${t}: 팀은 있는데 repo가 없어요`,
        what: "같은 번호의 repo를 찾지 못했어요.",
        why: "팀이 push할 곳이 없고, 마감 잠금·공개 전환도 이 팀 작업을 찾지 못해요.",
        fix: `${code("repos_plan")}으로 만들거나 repo 이름을 규칙에 맞게 바꾸세요.`,
      };
    case "repo_without_team":
      return {
        title: `${t}: repo는 있는데 팀이 없어요`,
        what: `${repo}와 번호가 같은 GitHub 팀이 없어요.`,
        why: "팀 권한이 붙지 않아서 팀원이 push할 수 없어요.",
        fix: `팀 이름이 규칙과 맞는지 확인하거나 ${code("teams_plan")}으로 팀을 만드세요.`,
      };
    case "team_lacks_repo_access":
      return {
        title: `${t}: 팀에 repo 권한이 없어요`,
        what: `팀이 ${repo}에 아무 권한도 없어요.`,
        why: "팀원이 자기 팀 repo에 push할 수 없어요.",
        fix: `${code("repos_plan")}으로 팀 권한을 주세요.`,
      };
    case "empty_team":
      return {
        title: `${t}: 팀원이 없어요`,
        what: "GitHub 팀에 아무도 없어요.",
        why: "아직 아무도 repo에서 작업할 수 없어요.",
        fix: "아래 '대기 중인 초대'에서 수락하지 않은 사람이 있는지 보세요. 수락하면 팀에 들어가요.",
      };
    case "in_several_teams":
      return {
        title: `${at(i.logins[0] ?? "")}이 여러 팀에 동시에 있어요`,
        what: `${(i.teams ?? []).map((n) => `${esc(n)}팀`).join(", ")}에 모두 들어가 있어요.`,
        why: "그 팀들의 repo를 모두 읽고 push할 수 있어요.",
        fix: `${code("teams_plan")}(action move_member)으로 한 팀에만 남기고 시트도 고치세요.`,
      };
    default:
      return { title: t, what: esc(i.message), why: "", fix: "" };
  }
}

function explainNext(n: HtmlNext, tz: string): string {
  switch (n.kind) {
    case "issues":
      return `<b>점검 결과 ${n.count ?? 0}건</b>을 확인하세요. 아래 '점검 결과'에 항목마다 고치는 방법이 있어요.`;
    case "deadline_passed_unlocked":
      return `<b>${esc(n.track)}</b> 마감(${when(n.deadline, tz)})이 지났는데 repo <b>${n.count ?? 0}개</b>가 아직 쓰기 가능해요. ${code("repos_plan")}(action freeze)으로 잠그세요.`;
    case "deadline_soon":
      return `<b>${esc(n.track)}</b> 마감(${when(n.deadline, tz)})까지 <b>${duration(n.minutes_left ?? 0)}</b> 남았어요. ${code("repos_plan")}(action freeze) 계획을 미리 만들어 보세요(만들기만 하면 아무것도 안 바뀌어요).`;
    case "members_create_repos":
      return `참가자가 org에 repo(public 포함)를 만들 수 있어요. ${code("repos_plan")}(action org_settings)으로 막으세요.`;
    case "undecided_apps":
      return `설치 요청은 왔는데 운영진 결정 기록이 없는 앱: <b>${(n.apps ?? []).map(esc).join(", ")}</b>. ${code("apps_review_plan")}(action review)으로 등급을 보고 action decide로 기록하세요. 승인 자체는 GitHub 화면에서 해요.`;
    case "writing_apps":
      return `<b>${(n.apps ?? []).map(esc).join(", ")}</b>은(는) 마감 잠금 뒤에도 repo에 쓸 수 있어요. 마감 때 GitHub 설정에서 일시 정지(Suspend)하거나 팀 repo를 빼세요.`;
    case "no_reviewers":
      return `멘토·심사위원이 아직 등록되지 않았어요. ${code("repos_plan")}(action reviewer_set → reviewers)으로 읽기 권한을 주세요${n.deadline ? ` (권한은 ${when(n.deadline, tz)}에 끝나요)` : ""}.`;
    default:
      return esc(n.message);
  }
}

const badge = (cls: string, text: string) => `<span class="b ${cls}">${esc(text)}</span>`;

export function renderStatusHtml(r: HtmlReport): string {
  const tz = r.schedule.timezone;
  const teamByNo = new Map(r.teams.map((t) => [t.team_no, t]));
  const s = r.summary;

  const card = (label: string, value: string, sub: string, warn: boolean) =>
    `<div class="card ${warn ? "warn" : ""}"><div class="muted">${esc(label)}</div><div class="v">${value}</div><div class="muted small">${sub}</div></div>`;
  const cards = s
    ? [
        card("팀 상태", `${s.teams_ok}/${s.teams}`, "문제 없는 팀", s.teams_ok < s.teams),
        card("조장", `${s.leaders_ok}/${s.teams}`, "maintainer 1명 + repo maintain", s.leaders_ok < s.teams),
        card("잠긴 repo", `${s.repos_locked}/${s.repos}`, "마감 잠금 적용", false),
        card("점검 결과", String(s.issues), "확인할 항목", s.issues > 0),
        card("설치된 앱", String(s.apps), `결정 없는 요청 ${r.app_requests.without_decision.length}개`, r.app_requests.without_decision.length > 0),
        card("멘토·심사위원", String(s.reviewers), "읽기 권한 등록", s.reviewers === 0),
        card("대기 중인 초대", String(s.pending_invitations), "아직 수락 안 함", s.pending_invitations > 0),
      ].join("")
    : "";

  const next = r.next.length ? `<ol class="todo">${r.next.map((n) => `<li>${explainNext(n, tz)}</li>`).join("")}</ol>` : '<p class="muted">지금 따로 할 일이 없어요.</p>';

  const trackRows = r.tracks
    .map((t) => {
      const left =
        t.minutes_to_deadline == null ? "" : t.minutes_to_deadline > 0 ? `<div class="muted small">${duration(t.minutes_to_deadline)} 남음</div>` : `<div class="muted small">${duration(t.minutes_to_deadline)} 지남</div>`;
      return `<tr><td>${esc(t.track)}</td><td>${esc(PHASE[t.phase] ?? t.phase)}</td><td>${when(t.deadline, tz)}${left}</td><td>${t.locked}/${t.repos}</td><td>${t.tagged}/${t.repos}</td></tr>`;
    })
    .join("");

  const issues = r.issues.length
    ? r.issues
        .map((i) => {
          const e = explainIssue(i, i.team_no ? teamByNo.get(i.team_no) : undefined);
          return `<div class="issue"><div class="it">${e.title}</div><dl><dt>무엇</dt><dd>${e.what}</dd><dt>왜 중요</dt><dd>${e.why}</dd><dt>고치는 법</dt><dd>${e.fix}</dd></dl></div>`;
        })
        .join("")
    : '<p class="muted">문제 없어요.</p>';

  const status = (t: HtmlTeam) => (t.issues.length ? t.issues.map((k) => badge("warn", ISSUE_LABEL[k] ?? k)).join(" ") : badge("ok", "정상"));
  const teamRows = r.teams
    .map((t) => {
      const leaders = t.leader_access.length ? t.leader_access.map((l) => `${at(l.login)} <span class="muted">${perm(l.permission)}</span>`).join("<br>") : '<span class="muted">—</span>';
      return `<tr class="${t.issues.length ? "flag" : ""}">
<td>${esc(t.team_no)}</td><td>${status(t)}</td><td>${link(t.repo_url, t.repo ?? "—")}${t.visibility === "public" ? ` ${badge("", "public")}` : ""}${t.archived ? ` ${badge("", "archived")}` : ""}</td>
<td>${leaders}</td><td>${t.members.length}</td><td>${perm(t.team_permission)}</td>
<td>${t.locked ? badge("ok", "잠김") : badge("", "쓰기 가능")}</td><td>${t.submission_tag ? "있음" : "—"}</td><td>${when(t.last_push_at, tz)}</td></tr>`;
    })
    .join("");

  const details = r.teams
    .map((t) => {
      const people = t.members.length
        ? t.members.map((m) => `${at(m)}${t.maintainers.includes(m) ? " <span class=\"muted\">(maintainer)</span>" : ""}`).join(", ")
        : '<span class="muted">없음</span>';
      const own = r.issues.filter((i) => i.team_no === t.team_no || (i.kind === "in_several_teams" && i.teams?.includes(t.team_no)));
      return `<details ${own.length ? "open" : ""}><summary><b>${esc(t.team_no)}팀</b> ${t.team ? `<span class="muted">${esc(t.team)}</span>` : ""} ${status(t)}</summary>
<dl class="grid"><dt>트랙 · 마감</dt><dd>${esc(t.track ?? "—")} · ${when(t.deadline, tz)}</dd>
<dt>팀원</dt><dd>${people}</dd>
<dt>repo</dt><dd>${link(t.repo_url, t.repo ?? "없음")} · ${esc(t.visibility ?? "—")}${t.archived ? " · archived" : ""}</dd>
<dt>권한</dt><dd>팀 ${perm(t.team_permission)}${t.leader_access.map((l) => ` · 조장 ${at(l.login)} ${perm(l.permission)}`).join("")}</dd>
<dt>잠금 · 태그</dt><dd>${t.locked ? "잠김(모두 읽기 권한)" : "쓰기 가능"} · 제출 태그 ${t.submission_tag ? "있음" : "없음"}</dd>
<dt>마지막 push</dt><dd>${when(t.last_push_at, tz)}</dd>
${own.length ? `<dt>확인할 것</dt><dd>${own.map((i) => explainIssue(i, t).title).join("<br>")}</dd>` : ""}</dl></details>`;
    })
    .join("");

  const apps = r.apps
    .map((a) => {
      const tier = a.self ? "self" : String(a.tier ?? "—");
      const perms = (a.permissions ?? {}) as Record<string, string>;
      const writes = ["contents", "administration", "workflows"].filter((k) => perms[k] === "write" || perms[k] === "admin");
      return `<tr><td>${esc(a.app_slug)}</td><td>${esc(TIER[tier] ?? tier)}</td><td>${esc(a.decision === "approve" ? "승인 기록" : a.decision === "reject" ? "거절 기록" : "기록 없음")}</td><td>${esc(a.repository_selection === "selected" ? "선택한 repo만" : a.repository_selection === "all" ? "모든 repo" : "—")}</td><td>${writes.length ? `${badge("warn", "가능")} <span class="muted small">${esc(writes.join(", "))}</span>` : "—"}</td><td>${a.suspended ? "정지됨" : ""}</td></tr>`;
    })
    .join("");

  const plans = r.recent_plans
    .map((p) => `<tr><td>${esc(PLAN_KIND[p.kind] ?? p.kind)}</td><td>${when(p.created_at, tz)}</td><td>${esc(PLAN_STATUS[p.status] ?? p.status)}</td><td>${p.done}/${p.changes}</td></tr>`)
    .join("");
  const invites = r.pending_invitations.length ? `<ul>${r.pending_invitations.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : '<p class="muted">없어요.</p>';

  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(r.event)} 현황</title>
<style>
:root{--bg:#fff;--fg:#1b1f24;--muted:#656d76;--line:#d0d7de;--card:#f6f8fa;--warn:#9a6700;--warnbg:#fff8c5;--ok:#1a7f37;--okbg:#dafbe1;--flag:#fff8f0}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--muted:#8d96a0;--line:#30363d;--card:#161b22;--warn:#d29922;--warnbg:#3b2e0a;--ok:#3fb950;--okbg:#0f2d1a;--flag:#21190f}}
*{box-sizing:border-box}body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:14px/1.6 system-ui,-apple-system,"Apple SD Gothic Neo","Noto Sans KR",sans-serif}
main{max-width:1100px;margin:0 auto}h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 8px;padding-top:8px;border-top:1px solid var(--line)}
.muted{color:var(--muted)}.small{font-size:12px}.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;min-width:600px}
th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}th{color:var(--muted);font-weight:600;white-space:nowrap}
tr.flag td{background:var(--flag)}a{color:inherit}code{font-size:12px;padding:0 4px;border-radius:4px;background:var(--card);border:1px solid var(--line)}
.b{display:inline-block;padding:0 7px;border-radius:10px;border:1px solid var(--line);font-size:12px;white-space:nowrap}
.b.warn{color:var(--warn);background:var(--warnbg);border-color:transparent}.b.ok{color:var(--ok);background:var(--okbg);border-color:transparent}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px;margin-top:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px}.card.warn{border-color:var(--warn)}.card .v{font-size:22px;font-weight:700}
.todo li{margin:4px 0}.issue{border:1px solid var(--line);border-left:4px solid var(--warn);border-radius:6px;padding:10px 12px;margin:8px 0}.it{font-weight:600;margin-bottom:4px}
dl{margin:0;display:grid;grid-template-columns:88px 1fr;gap:2px 12px}dt{color:var(--muted)}dd{margin:0}
details{border:1px solid var(--line);border-radius:6px;padding:8px 12px;margin:6px 0}summary{cursor:pointer}details dl{margin-top:8px}
.legend dt{font-weight:600;color:var(--fg)}.legend{grid-template-columns:110px 1fr}
</style></head><body><main>
<h1>${esc(r.event)} 현황</h1>
<p class="muted">${esc(r.org)} · ${when(r.generated_at, tz)} 기준 (${esc(tz)}) · 대회 시작 ${when(r.schedule.start_at, tz)}<br>만든 시점의 스냅샷이에요. 저절로 바뀌지 않으니 최신 상태는 다시 만들어서 보세요. 이 페이지는 GitHub에서 아무것도 바꾸지 않아요.</p>
<div class="cards">${cards}</div>
<h2>지금 할 일</h2>${next}
<h2>트랙</h2><div class="wrap"><table><tr><th>트랙</th><th>단계</th><th>마감</th><th>잠긴 repo</th><th>제출 태그</th></tr>${trackRows}</table></div>
<h2>점검 결과 (${r.issues.length})</h2>${issues}
<h2>팀 한눈에 보기 (${r.teams.length})</h2><div class="wrap"><table><tr><th>팀</th><th>상태</th><th>repo</th><th>조장 · 조장 repo 권한</th><th>인원</th><th>팀 권한</th><th>잠금</th><th>제출 태그</th><th>마지막 push</th></tr>${teamRows}</table></div>
<h2>팀별 상세</h2><p class="muted small">확인할 것이 있는 팀은 펼쳐져 있어요.</p>${details}
<h2>설치된 앱</h2>${apps ? `<div class="wrap"><table><tr><th>앱</th><th>정책 등급</th><th>운영진 결정</th><th>적용 범위</th><th>잠근 뒤 쓰기</th><th></th></tr>${apps}</table></div>` : '<p class="muted">설치된 앱이 없어요.</p>'}
<p class="muted small">설치 요청 메일 ${r.app_requests.total}건을 읽었어요. 앱은 GitHub이 API로 승인하게 해 주지 않아서, 승인·거절은 GitHub 설정 화면에서 직접 해야 해요.</p>
<h2>멘토·심사위원</h2><p>${r.reviewers.active}명 (멘토 ${r.reviewers.mentors}, 심사위원 ${r.reviewers.judges})${r.schedule.reviewers_expire_at ? ` · 읽기 권한 만료 ${when(r.schedule.reviewers_expire_at, tz)}` : ""}</p>
<h2>대기 중인 초대 (${r.pending_invitations.length})</h2><p class="muted small">이메일은 앞 두 글자만 보여요.</p>${invites}
<h2>최근 계획</h2>${plans ? `<div class="wrap"><table><tr><th>종류</th><th>만든 시각</th><th>상태</th><th>적용한 변경</th></tr>${plans}</table></div><p class="muted small">계획은 만든 뒤 15분 안에 확인 코드로 적용해야 해요. 지나면 만료되고 아무것도 바뀌지 않아요.</p>` : '<p class="muted">없어요.</p>'}
<h2>용어</h2><dl class="legend">
<dt>잠김</dt><dd>마감 잠금으로 팀과 조장 권한이 모두 읽기로 내려간 상태예요(또는 archive). org 소유자와 설치된 앱은 잠금 대상이 아니에요.</dd>
<dt>팀 권한</dt><dd>GitHub 팀이 자기 repo에 가진 권한이에요. 대회 중에는 쓰기(push), 잠그면 읽기(pull)예요.</dd>
<dt>조장 repo 권한</dt><dd>조장(팀 maintainer)이 repo에 직접 받은 권한이에요. 보통 maintain이에요.</dd>
<dt>제출 태그</dt><dd>잠글 때 기본 브랜치 마지막 커밋에 붙이는 표시예요. 마감 시점 코드가 무엇이었는지 남겨요.</dd>
<dt>마지막 push</dt><dd>GitHub 서버 기록 기준이라 커밋 날짜와 달리 조작할 수 없어요.</dd>
</dl>
</main></body></html>
`;
}
