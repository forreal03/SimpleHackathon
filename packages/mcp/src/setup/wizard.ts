// setup_wizard action github (SPEC 9.4 step 3, SET-3, SET-4): a page on 127.0.0.1 that creates the org's GitHub App
// through the manifest flow, or takes an existing App's id and private key. The key goes from GitHub (or the file the
// operator picks) straight into the keychain or secrets.env; it never passes through the model.
import { createPrivateKey, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { REQUIRED_APP_PERMS } from "../ops/read.js";
import { storePrivateKey, writeSettings } from "./settings.js";

export const WIZARD_TTL_MS = 15 * 60 * 1000;
const MAX_BODY = 64 * 1024;

let open: { server: Server; timer: NodeJS.Timeout } | null = null;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const page = (title: string, body: string) =>
  `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>` +
  `<body style="font:16px/1.6 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem"><h1 style="font-size:1.4rem">${esc(title)}</h1>${body}</body></html>`;

function reply(res: ServerResponse, status: number, html: string) {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer" });
  res.end(html);
}

async function body(req: IncomingMessage): Promise<URLSearchParams> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > MAX_BODY) throw new Error("too large");
    chunks.push(c);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function close() {
  if (!open) return;
  clearTimeout(open.timer);
  open.server.close();
  open = null;
}

/** What the wizard saved: App id and where the key went. Never the key. */
function save(app: { id: string; slug?: string; client_id?: string }, pem: string) {
  createPrivateKey(pem); // throws on anything that is not a private key
  const where = storePrivateKey(pem);
  writeSettings({ github: { app_id: app.id, ...(app.slug ? { slug: app.slug } : {}), ...(app.client_id ? { client_id: app.client_id } : {}) } });
  return where;
}

/**
 * Opens the page and returns its one-time link. One wizard at a time: a new call closes the old page. The page
 * closes itself when it is done or after 15 minutes.
 */
export async function startGithubWizard(org: string, opts: { fetch?: typeof fetch } = {}): Promise<{ url: string; expires_at: string }> {
  close();
  const doFetch = opts.fetch ?? fetch;
  const token = randomBytes(24).toString("base64url");
  const state = randomBytes(24).toString("base64url");
  const expires = Date.now() + WIZARD_TTL_MS;
  let port = 0;
  const base = () => `http://127.0.0.1:${port}/${token}`;

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.headers.host !== `127.0.0.1:${port}` || Date.now() > expires || !url.pathname.startsWith(`/${token}/`)) return reply(res, 404, page("없는 페이지", "<p>링크가 틀렸거나 만료되었습니다. setup_wizard를 다시 부르세요.</p>"));
      const step = url.pathname.slice(token.length + 2);
      if (req.method === "GET" && step === "") {
        const manifest = {
          name: `hackathon-ops ${org}`.slice(0, 34),
          url: "https://www.npmjs.com/package/simple-hackathon-ops-mcp",
          redirect_url: `${base()}/callback`,
          public: false,
          default_permissions: REQUIRED_APP_PERMS,
          default_events: [],
        };
        return reply(
          res,
          200,
          page(
            `${org}의 GitHub App`,
            `<h2 style="font-size:1.1rem">새 App 만들기</h2><p>GitHub에서 App 이름을 확인하고 만들면 이 페이지로 돌아옵니다. 개인 키는 이 컴퓨터의 키체인에 바로 저장됩니다.</p>` +
              `<form method="post" action="https://github.com/organizations/${encodeURIComponent(org)}/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${esc(JSON.stringify(manifest))}"><button>GitHub에서 App 만들기</button></form>` +
              `<h2 style="font-size:1.1rem">이미 있는 App 연결</h2><form method="post" action="${base()}/key"><input type="hidden" name="state" value="${state}">` +
              `<p><label>App ID <input name="app_id" inputmode="numeric" pattern="[0-9]+" required></label></p>` +
              `<p><label>개인 키 파일(.pem) <input type="file" accept=".pem" required onchange="this.files[0].text().then(t=>this.form.pem.value=t)"></label><input type="hidden" name="pem"></p><button>연결</button></form>`,
          ),
        );
      }
      if (req.method === "GET" && step === "callback") {
        const code = url.searchParams.get("code") ?? "";
        if (!same(url.searchParams.get("state") ?? "", state) || !/^[\w-]{1,100}$/.test(code)) return reply(res, 400, page("확인 실패", "<p>요청을 확인하지 못했습니다. setup_wizard를 다시 부르세요.</p>"));
        const r = await doFetch(`https://api.github.com/app-manifests/${code}/conversions`, { method: "POST", headers: { accept: "application/vnd.github+json", "user-agent": "simple-hackathon-ops" } });
        if (!r.ok) return reply(res, 502, page("App 정보를 받지 못함", `<p>GitHub이 ${r.status}로 답했습니다. code는 1시간 안에 한 번만 쓸 수 있습니다. setup_wizard를 다시 부르세요.</p>`));
        const app = (await r.json()) as { id: number; slug: string; client_id: string; pem: string };
        const where = save({ id: String(app.id), slug: app.slug, client_id: app.client_id }, app.pem);
        reply(res, 200, page("App을 만들었습니다", `<p>App ID ${esc(String(app.id))}를 config.json에, 개인 키를 ${where === "keychain" ? "키체인" : "secrets.env(권한 0600)"}에 저장했습니다.</p><p><a href="https://github.com/apps/${encodeURIComponent(app.slug)}/installations/new">${esc(org)}에 설치하기</a> 뒤 대화로 돌아가 doctor를 부르세요.</p>`));
        return close();
      }
      if (req.method === "POST" && step === "key") {
        const form = await body(req);
        const appId = form.get("app_id") ?? "";
        if (!same(form.get("state") ?? "", state) || !/^\d{1,12}$/.test(appId)) return reply(res, 400, page("확인 실패", "<p>요청이나 App ID를 확인하지 못했습니다.</p>"));
        let where: string;
        try {
          where = save({ id: appId }, form.get("pem") ?? "");
        } catch {
          return reply(res, 400, page("개인 키가 아닙니다", "<p>GitHub App 설정 화면에서 받은 .pem 파일을 골라 주세요.</p>"));
        }
        reply(res, 200, page("App을 연결했습니다", `<p>App ID를 config.json에, 개인 키를 ${where === "keychain" ? "키체인" : "secrets.env(권한 0600)"}에 저장했습니다. 대화로 돌아가 doctor를 부르세요.</p>`));
        return close();
      }
      reply(res, 404, page("없는 페이지", ""));
    } catch {
      reply(res, 500, page("오류", "<p>처리하지 못했습니다. setup_wizard를 다시 부르세요.</p>"));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
  open = { server, timer: setTimeout(close, WIZARD_TTL_MS) };
  open.timer.unref();
  server.unref();
  return { url: `${base()}/`, expires_at: new Date(expires).toISOString() };
}

export const closeWizard = close;
