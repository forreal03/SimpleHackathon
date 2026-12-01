// setup_wizard action github (SPEC 9.4 step 3, SET-3, SET-4): a page on 127.0.0.1 that creates the org's GitHub App
// through the manifest flow, or takes an existing App's id and private key. The key goes from GitHub (or the file the
// operator picks) straight into the keychain or secrets.env; it never passes through the model.
import { createPrivateKey } from "node:crypto";
import { REQUIRED_APP_PERMS } from "../ops/read.js";
import { closePage, esc, openPage, type LocalPage } from "./page.js";
import { storePrivateKey, writeSettings } from "./settings.js";

export { WIZARD_TTL_MS } from "./page.js";

/** What the wizard saved: App id and where the key went. Never the key. */
function save(app: { id: string; slug?: string; client_id?: string }, pem: string) {
  createPrivateKey(pem); // throws on anything that is not a private key
  const where = storePrivateKey(pem);
  writeSettings({ github: { app_id: app.id, ...(app.slug ? { slug: app.slug } : {}), ...(app.client_id ? { client_id: app.client_id } : {}) } });
  return where === "keychain" ? "키체인" : "secrets.env(권한 0600)";
}

/** Opens the page and returns its one-time link. The page closes itself when it is done or after 15 minutes. */
export async function startGithubWizard(org: string, opts: { fetch?: typeof fetch } = {}): Promise<LocalPage> {
  const doFetch = opts.fetch ?? fetch;
  return openPage(`github:${org}`, async (req, step, url, p) => {
    if (req.method === "GET" && step === "") {
      const manifest = {
        name: `hackathon-ops ${org}`.slice(0, 34),
        url: "https://www.npmjs.com/package/simple-hackathon-ops-mcp",
        redirect_url: `${p.base}/callback`,
        public: false,
        default_permissions: REQUIRED_APP_PERMS,
        default_events: [],
      };
      return p.reply(
        200,
        `${org}의 GitHub App`,
        `<h2 style="font-size:1.1rem">새 App 만들기</h2><p>GitHub에서 App 이름을 확인하고 만들면 이 페이지로 돌아옵니다. 개인 키는 이 컴퓨터의 키체인에 바로 저장됩니다.</p>` +
          `<form method="post" action="https://github.com/organizations/${encodeURIComponent(org)}/settings/apps/new?state=${p.state}"><input type="hidden" name="manifest" value="${esc(JSON.stringify(manifest))}"><button>GitHub에서 App 만들기</button></form>` +
          `<h2 style="font-size:1.1rem">이미 있는 App 연결</h2><form method="post" action="${p.base}/key"><input type="hidden" name="state" value="${p.state}">` +
          `<p><label>App ID <input name="app_id" inputmode="numeric" pattern="[0-9]+" required></label></p>` +
          `<p><label>개인 키 파일(.pem) <input type="file" accept=".pem" required onchange="this.files[0].text().then(t=>this.form.pem.value=t)"></label><input type="hidden" name="pem"></p><button>연결</button></form>`,
      );
    }
    if (req.method === "GET" && step === "callback") {
      const code = url.searchParams.get("code") ?? "";
      if (!p.stateOk(url) || !/^[\w-]{1,100}$/.test(code)) return p.reply(400, "확인 실패", "<p>요청을 확인하지 못했습니다. setup_wizard를 다시 부르세요.</p>");
      const r = await doFetch(`https://api.github.com/app-manifests/${code}/conversions`, { method: "POST", headers: { accept: "application/vnd.github+json", "user-agent": "simple-hackathon-ops" } });
      if (!r.ok) return p.reply(502, "App 정보를 받지 못함", `<p>GitHub이 ${r.status}로 답했습니다. code는 1시간 안에 한 번만 쓸 수 있습니다. setup_wizard를 다시 부르세요.</p>`);
      const app = (await r.json()) as { id: number; slug: string; client_id: string; pem: string };
      const where = save({ id: String(app.id), slug: app.slug, client_id: app.client_id }, app.pem);
      p.reply(200, "App을 만들었습니다", `<p>App ID ${esc(String(app.id))}를 config.json에, 개인 키를 ${where}에 저장했습니다.</p><p><a href="https://github.com/apps/${encodeURIComponent(app.slug)}/installations/new">${esc(org)}에 설치하기</a> 뒤 대화로 돌아가 doctor를 부르세요.</p>`);
      return p.done();
    }
    if (req.method === "POST" && step === "key") {
      const form = await p.form();
      const appId = form.get("app_id") ?? "";
      if (!p.stateOk(form) || !/^\d{1,12}$/.test(appId)) return p.reply(400, "확인 실패", "<p>요청이나 App ID를 확인하지 못했습니다.</p>");
      let where: string;
      try {
        where = save({ id: appId }, form.get("pem") ?? "");
      } catch {
        return p.reply(400, "개인 키가 아닙니다", "<p>GitHub App 설정 화면에서 받은 .pem 파일을 골라 주세요.</p>");
      }
      p.reply(200, "App을 연결했습니다", `<p>App ID를 config.json에, 개인 키를 ${where}에 저장했습니다. 대화로 돌아가 doctor를 부르세요.</p>`);
      return p.done();
    }
  });
}

export const closeWizard = closePage;
