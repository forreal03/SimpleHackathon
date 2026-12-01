// The setup wizard's local page (SPEC 9.4, SET-3): one page at a time on 127.0.0.1, a one-time path token, a 15-minute
// TTL, a Host check and a CSRF state. setup_wizard action github and action google put their forms on it; secrets go
// from the page (or the service it talks to) straight into the keychain and never through the model.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export const WIZARD_TTL_MS = 15 * 60 * 1000;
const MAX_BODY = 64 * 1024;

export interface LocalPage {
  url: string;
  expires_at: string;
}

/** What a page handler gets: where it lives, its CSRF state and how to answer. */
export interface PageCtx {
  base: string;
  state: string;
  /** Whether a form's state is this page's (constant time). */
  stateOk(form: URLSearchParams | URL): boolean;
  reply(status: number, title: string, body: string): void;
  form(): Promise<URLSearchParams>;
  /** Closes the page once its work is done. */
  done(): void;
}
export type PageHandler = (req: IncomingMessage, step: string, url: URL, p: PageCtx) => Promise<void>;

let open: { server: Server; timer: NodeJS.Timeout; key: string; page: LocalPage } | null = null;

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const html = (title: string, body: string) =>
  `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>` +
  `<body style="font:16px/1.6 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem"><h1 style="font-size:1.4rem">${esc(title)}</h1>${body}</body></html>`;

function send(res: ServerResponse, status: number, text: string) {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer" });
  res.end(text);
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > MAX_BODY) throw new Error("too large");
    chunks.push(c);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

export function closePage() {
  if (!open) return;
  clearTimeout(open.timer);
  open.server.close();
  open = null;
}

/** The page open for `key` (e.g. "google:<event>"), if it is still open: a client that re-asks gets the same link. */
export function currentPage(key: string): LocalPage | null {
  return open && open.key === key && Date.parse(open.page.expires_at) > Date.now() ? open.page : null;
}

/** Opens a page and returns its one-time link. A new page closes the old one; a page closes after 15 minutes. */
export async function openPage(key: string, handler: PageHandler): Promise<LocalPage> {
  closePage();
  const token = randomBytes(24).toString("base64url");
  const state = randomBytes(24).toString("base64url");
  const expires = Date.now() + WIZARD_TTL_MS;
  let port = 0;
  const server = createServer(async (req, res) => {
    const reply = (status: number, title: string, body: string) => send(res, status, html(title, body));
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.headers.host !== `127.0.0.1:${port}` || Date.now() > expires || !url.pathname.startsWith(`/${token}/`)) {
        return reply(404, "없는 페이지", "<p>링크가 틀렸거나 만료되었습니다. setup_wizard를 다시 부르세요.</p>");
      }
      const ctx: PageCtx = {
        base: `http://127.0.0.1:${port}/${token}`,
        state,
        stateOk: (f) => same((f instanceof URL ? f.searchParams : f).get("state") ?? "", state),
        reply,
        form: () => readForm(req),
        done: () => {
          if (open?.server === server) closePage();
        },
      };
      await handler(req, url.pathname.slice(token.length + 2), url, ctx);
      if (!res.headersSent) reply(404, "없는 페이지", "");
    } catch {
      if (!res.headersSent) reply(500, "오류", "<p>처리하지 못했습니다. setup_wizard를 다시 부르세요.</p>");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
  const page = { url: `http://127.0.0.1:${port}/${token}/`, expires_at: new Date(expires).toISOString() };
  open = { server, timer: setTimeout(closePage, WIZARD_TTL_MS), key, page };
  open.timer.unref();
  server.unref();
  return page;
}
