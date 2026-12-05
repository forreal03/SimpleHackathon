// setup_wizard action google (SPEC 9.4 steps 5–7, SET-6): on the same local page as the GitHub part, the participant
// sign-in client id (a public value), the clasp login hint, and the connection code from the sheet menu, which the
// page exchanges for an operator key straight into the keychain. The key never reaches the model.
import { existsSync, readFileSync } from "node:fs";
import { editYaml } from "@simple-hackathon/core";
import path from "node:path";
import { eventDir } from "../config/load.js";
import { UserError, writeAtomic } from "../lib/util.js";
import { esc, openPage, type LocalPage } from "../setup/page.js";
import { safeSettings, writeSettings } from "../setup/settings.js";
import { exchangeCode, health, WEB_APP_URL } from "./backend-client.js";
import { readBinding, storeOperatorKey, writeBinding } from "./binding.js";
import { CLASP_VERSION } from "./clasp.js";
import { LINKS } from "./preflight.js";

export const CLIENT_ID = /^\d{6,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$/;
const h2 = (t: string) => `<h2 style="font-size:1.1rem">${t}</h2>`;
const link = (href: string, text: string) => `<a href="${esc(href)}" target="_blank" rel="noreferrer">${esc(text)}</a>`;

export async function startGoogleWizard(event: string, operator: string): Promise<LocalPage> {
  if (!existsSync(path.join(eventDir(event), "event.yaml"))) throw new UserError(`No config for event "${event}" (looked for events/${event}/event.yaml).`);
  return openPage(`google:${event}`, async (req, step, _url, p) => {
    const binding = readBinding(event);
    if (req.method === "GET" && step === "") {
      const clientId = safeSettings().google?.client_id;
      const needUrl = !binding?.web_app_url;
      return p.reply(
        200,
        `${event} 대회의 Google 연결`,
        h2("1. 참가자 로그인 클라이언트 ID") +
          `<p>${link(LINKS.oauth_clients, "Google Cloud 콘솔")}에서 "웹 애플리케이션" OAuth 클라이언트를 만들고 승인된 JavaScript 원본에 사이트 주소를 넣습니다. ${link(LINKS.oauth_audience, "대상(Audience)")}은 "In production"으로 둡니다. Testing이면 등록한 테스트 사용자만 로그인할 수 있습니다.</p>` +
          `<p>${clientId ? "저장된 클라이언트 ID가 있습니다. 바꾸려면 새 값을 넣으세요." : "아직 저장된 클라이언트 ID가 없습니다."}</p>` +
          `<form method="post" action="${p.base}/client"><input type="hidden" name="state" value="${p.state}"><p><label>클라이언트 ID <input name="client_id" size="60" required></label></p><button>저장</button></form>` +
          h2("2. clasp 로그인(Tier 1, PC당 한 번)") +
          `<p>터미널에서 <code>npx -y @google/clasp@${CLASP_VERSION} login</code>을 실행하고 브라우저에서 허용합니다. 브라우저 창 하나에는 Google 계정 하나만 로그인해 두세요.</p>` +
          h2("3. 연결 코드") +
          `<p>대회 시트에서 메뉴 SimpleHackathon › 연결을 누르고 권한을 허용하면 10분짜리 연결 코드가 나옵니다. 그 코드를 넣으면 운영자 키가 이 컴퓨터의 키체인에 저장됩니다.</p>` +
          `<form method="post" action="${p.base}/connect"><input type="hidden" name="state" value="${p.state}">` +
          (needUrl ? `<p><label>웹 앱 주소(편집기의 배포 › 배포 관리에서 복사, /exec로 끝남) <input name="web_app_url" size="60" required></label></p>` : "") +
          `<p><label>연결 코드 <input name="code" autocomplete="off" required></label></p><button>연결</button></form>`,
      );
    }
    if (req.method !== "POST" || (step !== "client" && step !== "connect")) return;
    const form = await p.form();
    if (!p.stateOk(form)) return p.reply(400, "확인 실패", "<p>요청을 확인하지 못했습니다. setup_wizard를 다시 부르세요.</p>");
    const back = `<p><a href="${p.base}/">돌아가기</a></p>`;

    if (step === "client") {
      const clientId = (form.get("client_id") ?? "").trim();
      if (!CLIENT_ID.test(clientId)) return p.reply(400, "클라이언트 ID가 아닙니다", `<p>…apps.googleusercontent.com으로 끝나는 클라이언트 ID를 넣어 주세요. 클라이언트 보안 비밀번호는 필요 없습니다.</p>${back}`);
      writeSettings({ google: { ...safeSettings().google, client_id: clientId } });
      // A public value the backend checks ID tokens against: into the event's config, published by event_plan (SPEC 9.4).
      const file = path.join(eventDir(event), "event.yaml");
      writeAtomic(file, editYaml(readFileSync(file, "utf8"), [{ path: "site.google_client_id", value: clientId }]));
      return p.reply(200, "클라이언트 ID를 저장했습니다", `<p>config.json과 이 대회 event.yaml의 site.google_client_id에 저장했습니다. 대화에서 event_plan과 plan_apply로 시트와 사이트에 반영합니다.</p>${back}`);
    }

    const url = binding?.web_app_url ?? (form.get("web_app_url") ?? "").trim();
    const code = (form.get("code") ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!WEB_APP_URL.test(url)) return p.reply(400, "웹 앱 주소가 아닙니다", `<p>https://script.google.com/…/exec 모양의 주소를 넣어 주세요.</p>${back}`);
    if (code.length !== 12) return p.reply(400, "연결 코드가 아닙니다", `<p>시트 대화상자의 12글자 코드를 넣어 주세요.</p>${back}`);
    let got;
    try {
      got = await exchangeCode(url, code);
    } catch (e) {
      return p.reply(400, "연결하지 못했습니다", `<p>${esc((e as Error).message)}</p>${back}`);
    }
    if (binding?.script_id && binding.script_id !== got.script_id) {
      return p.reply(409, "다른 백엔드입니다", `<p>이 대회는 다른 Apps Script 프로젝트에 묶여 있습니다. 대회 시트에서 받은 코드인지 확인해 주세요.</p>${back}`);
    }
    const where = storeOperatorKey(event, operator, got.operator, got.key);
    const checked = await health(url).catch(() => null);
    writeBinding(event, {
      provisioning_mode: binding?.provisioning_mode ?? "tier0",
      web_app_url: url,
      deployment_id: binding?.deployment_id ?? WEB_APP_URL.exec(url)![1],
      script_id: got.script_id,
      sheet_id: got.sheet_id,
      kit: binding?.kit ?? got.kit,
    });
    const healthy = checked?.kind === "json" && checked.data.script_id === got.script_id;
    p.reply(
      200,
      "연결했습니다",
      `<p>운영자 ${esc(got.operator)}의 키를 ${where === "keychain" ? "키체인" : "secrets.env(권한 0600)"}에 저장했습니다. ${healthy ? "health 확인도 통과했습니다." : "health는 대화에서 doctor로 확인합니다."} 대화로 돌아가세요.</p>`,
    );
    p.done();
  });
}
