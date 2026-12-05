/**
 * Renders the status tool (0.2.0 status_report) as one self-contained HTML file (no scripts, no external requests),
 * so operators can open or share a read-only dashboard without running a web server.
 * Every value that a participant can influence is escaped; only github.com URLs become links.
 */

import type { statusReport } from "./status.js";
import { ISSUE_LABEL, ISSUE_TEXT, NEXT_TEXT, PERM, PHASE, PLAN_KIND, PLAN_STATUS, STATUS_CSS, TIER } from "../text.js";
import { fill } from "../lib/util.js";
import { writesAfterLock } from "../apps/policy.js";

/** The report statusReport builds (one type, so the page cannot drift from the tool result). */
type HtmlReport = Awaited<ReturnType<typeof statusReport>>;
type HtmlTeam = HtmlReport["teams"][number];
type HtmlIssue = HtmlReport["issues"][number];
type HtmlNext = HtmlReport["next"][number];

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

const perm = (p: string | null | undefined) => esc(PERM[p ?? "none"] ?? p);

/** What / why / how, in Korean, from the structured issue (the words are ISSUE_TEXT in text.ts). */
function explainIssue(i: HtmlIssue, team: HtmlTeam | undefined): { title: string; what: string; why: string; fix: string } {
  const t = i.team_no ? `${esc(i.team_no)}팀` : "";
  const text = ISSUE_TEXT[i.kind];
  if (!text) return { title: t, what: esc(i.message), why: "", fix: "" };
  const vars = {
    t,
    repo: i.repo ? code(i.repo) : "repo",
    members: team?.members.length ?? 0,
    count: i.logins.length,
    logins: i.logins.map(at).join(", "),
    login: at(i.logins[0] ?? ""),
    perm: perm(i.permission),
    team_perm: perm(team?.team_permission),
    teams: (i.teams ?? []).map((n) => `${esc(n)}팀`).join(", "),
  };
  return { title: fill(text.title, vars), what: fill(text.what, vars), why: fill(text.why, vars), fix: fill(text.fix, vars) };
}

function explainNext(n: HtmlNext, tz: string): string {
  const text = NEXT_TEXT[n.kind];
  if (!text) return esc(n.message);
  return fill(text, {
    count: n.count ?? 0,
    track: esc(n.track),
    deadline: when(n.deadline, tz),
    left: duration(n.minutes_left ?? 0),
    apps: (n.apps ?? []).map(esc).join(", "),
    until: n.deadline ? ` (권한은 ${when(n.deadline, tz)}에 끝납니다)` : "",
  });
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

  const next = r.next.length ? `<ol class="todo">${r.next.map((n) => `<li>${explainNext(n, tz)}</li>`).join("")}</ol>` : '<p class="muted">지금 따로 할 일이 없습니다.</p>';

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
    : '<p class="muted">문제 없습니다.</p>';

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
      const writes = writesAfterLock(perms);
      return `<tr><td>${esc(a.app_slug)}</td><td>${esc(TIER[tier] ?? tier)}</td><td>${esc(a.decision === "approve" ? "승인 기록" : a.decision === "reject" ? "거절 기록" : "기록 없음")}</td><td>${esc(a.repository_selection === "selected" ? "선택한 repo만" : a.repository_selection === "all" ? "모든 repo" : "—")}</td><td>${writes.length ? `${badge("warn", "가능")} <span class="muted small">${esc(writes.join(", "))}</span>` : "—"}</td><td>${a.suspended ? "정지됨" : ""}</td></tr>`;
    })
    .join("");

  const plans = r.recent_plans
    .map((p) => `<tr><td>${esc(PLAN_KIND[p.kind] ?? p.kind)}</td><td>${when(p.created_at, tz)}</td><td>${esc(PLAN_STATUS[p.status] ?? p.status)}</td><td>${p.done}/${p.changes}</td></tr>`)
    .join("");
  const invites = r.pending_invitations.length ? `<ul>${r.pending_invitations.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : '<p class="muted">없습니다.</p>';

  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(r.event)} 현황</title>
<style>
${STATUS_CSS}</style></head><body><main>
<h1>${esc(r.event)} 현황</h1>
<p class="muted">${esc(r.org)} · ${when(r.generated_at, tz)} 기준 (${esc(tz)}) · 대회 시작 ${when(r.schedule.start_at, tz)}<br>만든 시점의 스냅샷입니다. 저절로 바뀌지 않으니 최신 상태는 다시 만들어서 보세요. 이 페이지는 GitHub에서 아무것도 바꾸지 않습니다.</p>
<div class="cards">${cards}</div>
<h2>지금 할 일</h2>${next}
<h2>트랙</h2><div class="wrap"><table><tr><th>트랙</th><th>단계</th><th>마감</th><th>잠긴 repo</th><th>제출 태그</th></tr>${trackRows}</table></div>
<h2>점검 결과 (${r.issues.length})</h2>${issues}
<h2>팀 한눈에 보기 (${r.teams.length})</h2><div class="wrap"><table><tr><th>팀</th><th>상태</th><th>repo</th><th>조장 · 조장 repo 권한</th><th>인원</th><th>팀 권한</th><th>잠금</th><th>제출 태그</th><th>마지막 push</th></tr>${teamRows}</table></div>
<h2>팀별 상세</h2><p class="muted small">확인할 것이 있는 팀은 펼쳐져 있습니다.</p>${details}
<h2>설치된 앱</h2>${apps ? `<div class="wrap"><table><tr><th>앱</th><th>정책 등급</th><th>운영진 결정</th><th>적용 범위</th><th>잠근 뒤 쓰기</th><th></th></tr>${apps}</table></div>` : '<p class="muted">설치된 앱이 없습니다.</p>'}
<p class="muted small">설치 요청 메일 ${r.app_requests.total}건을 읽었습니다. 앱은 GitHub이 API로 승인하게 해 주지 않아서 승인·거절은 GitHub 설정 화면에서 직접 해야 합니다.</p>
<h2>멘토·심사위원</h2><p>${r.reviewers.active}명 (멘토 ${r.reviewers.mentors}, 심사위원 ${r.reviewers.judges})${r.schedule.reviewers_expire_at ? ` · 읽기 권한 만료 ${when(r.schedule.reviewers_expire_at, tz)}` : ""}</p>
<h2>대기 중인 초대 (${r.pending_invitations.length})</h2><p class="muted small">이메일은 앞 두 글자만 보입니다.</p>${invites}
<h2>최근 계획</h2>${plans ? `<div class="wrap"><table><tr><th>종류</th><th>만든 시각</th><th>상태</th><th>적용한 변경</th></tr>${plans}</table></div><p class="muted small">계획은 만든 뒤 15분 안에 확인 코드로 적용해야 합니다. 지나면 만료되고 아무것도 바뀌지 않습니다.</p>` : '<p class="muted">없습니다.</p>'}
<h2>용어</h2><dl class="legend">
<dt>잠김</dt><dd>마감 잠금으로 팀과 조장 권한이 모두 읽기로 내려간 상태입니다(또는 archive). org 소유자와 설치된 앱은 잠금 대상이 아닙니다.</dd>
<dt>팀 권한</dt><dd>GitHub 팀이 자기 repo에 가진 권한입니다. 대회 중에는 쓰기(push), 잠그면 읽기(pull)입니다.</dd>
<dt>조장 repo 권한</dt><dd>조장(팀 maintainer)이 repo에 직접 받은 권한입니다. 보통 maintain입니다.</dd>
<dt>제출 태그</dt><dd>잠글 때 기본 브랜치 마지막 커밋에 붙이는 표시입니다. 마감 시점 코드가 무엇이었는지 남깁니다.</dd>
<dt>마지막 push</dt><dd>GitHub 서버 기록 기준이라 커밋 날짜와 달리 조작할 수 없습니다.</dd>
</dl>
</main></body></html>
`;
}
