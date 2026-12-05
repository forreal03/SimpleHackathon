#!/usr/bin/env node
// U7 observation (SPEC 8.7): asks the kit test backend's anonymous health once and appends one line to a log outside
// the repository, to see whether Apps Script asks the deployer to approve again after some days. Run it once a day.
//
//   node scripts/google-health-log.mjs
//
// It reads the web app address from $SHK_KIT_HOME/kit-google.json (default ~/.simplehackathon-kit, see CONTRIBUTING
// "키트 시험 계정") and writes $SHK_KIT_HOME/logs/u7-health.jsonl. The log keeps the answer's kind and health fields
// but no script id, address or account. Redirects are followed by hand like the kit's backend client: a 403 at the
// web app means "not approved", a redirect to accounts.google.com means "access is not Anyone".
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const home = process.env.SHK_KIT_HOME || path.join(homedir(), ".simplehackathon-kit");
const confFile = path.join(home, "kit-google.json");
if (!existsSync(confFile)) {
  console.error(`${confFile}이 없습니다. CONTRIBUTING의 "키트 시험 계정"을 보세요.`);
  process.exit(2);
}
const url = JSON.parse(readFileSync(confFile, "utf8")).backend?.web_app_url;
if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url ?? "")) {
  console.error(`${confFile}에 backend.web_app_url이 없습니다.`);
  process.exit(2);
}

async function check() {
  const started = Date.now();
  let target = new URL(url);
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(target, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
    if (res.status >= 300 && res.status < 400) {
      const next = new URL(res.headers.get("location") ?? "", target);
      if (next.hostname === "accounts.google.com") return { kind: "login", status: res.status, ms: Date.now() - started };
      target = next;
      continue;
    }
    const text = await res.text();
    const base = { status: res.status, ms: Date.now() - started };
    if (res.status === 403 && target.hostname === "script.google.com") return { kind: "unauthorized", ...base };
    try {
      const h = JSON.parse(text);
      return {
        kind: "json",
        ...base,
        ok: h.ok,
        kit: h.kit,
        missing_scopes: h.missing_scopes,
        self_test: h.self_test?.ok ?? null,
        setup: h.setup,
        operator_keys: h.secrets?.operator_keys ?? null,
        config_revision: h.config_revision,
        core_sha256: typeof h.sha256?.["Core.gs"] === "string" ? h.sha256["Core.gs"].slice(0, 12) : null,
      };
    } catch {
      return { kind: "other", ...base, excerpt: text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) };
    }
  }
  return { kind: "other", status: 0, excerpt: "too many redirects" };
}

const result = await check().catch((e) => ({ kind: "error", excerpt: String(e.message).slice(0, 120) }));
const line = { at: new Date().toISOString(), ...result };
mkdirSync(path.join(home, "logs"), { recursive: true });
appendFileSync(path.join(home, "logs", "u7-health.jsonl"), `${JSON.stringify(line)}\n`);
const say = {
  json: `health 응답 ok=${line.ok}, 빠진 권한 ${JSON.stringify(line.missing_scopes)}`,
  unauthorized: "승인 필요(HTTP 403): 재승인을 요구받았습니다",
  login: "로그인 페이지로 이동: 액세스 설정이 바뀌었습니다",
  other: `다른 응답(HTTP ${line.status}): ${line.excerpt}`,
  error: `요청 실패: ${line.excerpt}`,
}[line.kind];
console.log(`${line.at} ${say}`);
