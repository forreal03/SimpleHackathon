// The harness behind a web app address, for tests that talk HTTP to the backend (the MCP's Google side, the site).
//
// A deployed Apps Script web app answers /macros/s/<deployment>/exec with a 302 to script.googleusercontent.com,
// where the output waits under a one-time key; fetch follows the redirect (and a POST becomes a GET). This fake
// does the same on one 127.0.0.1 port. Besides "ok" it has two states for PROV-4: "unauthorized" (the owner has not
// approved the scopes yet: an HTML page with HTTP 403, no redirect) and "login" (access is not "Anyone": a redirect
// to the Google sign-in page). Both follow what the real web app answered in M3 step B (test/fixtures/google-real.json).
import { randomUUID } from "node:crypto";
import http from "node:http";

export const UNAUTHORIZED_PAGE = '<!DOCTYPE html><html lang="ko"><head><title>액세스 거부됨</title></head><body><div>액세스 거부됨</div><div>Drive 액세스 권한 필요</div></body></html>';

/**
 * @param {{ get: Function, postText: Function }} gas  a harness from createGas
 * @param {{ deployment?: string | null, echo?: string }} [options]  `deployment: null` answers any deployment id (the
 *   fake clasp makes new ones); `echo` is the origin the 302 points at, e.g. "https://script.googleusercontent.com"
 *   as on Google when a preload maps that host back here (default: this server)
 * @returns {Promise<{ url: string, base: string, setState(s: "ok"|"unauthorized"|"login"): void, requests: object[], close(): Promise<void> }>}
 */
export async function startFakeWebapp(gas, { deployment = "deployment-test-0001", echo = null } = {}) {
  let state = "ok";
  const outputs = new Map();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString("utf8");
    requests.push({ method: req.method, path: u.pathname, body });
    if (u.pathname === "/macros/echo") {
      const out = outputs.get(u.searchParams.get("user_content_key"));
      outputs.delete(u.searchParams.get("user_content_key"));
      if (!out) return send(res, 404, "text/html", "<html><body>Sorry, unable to open the file at this time.</body></html>");
      return send(res, 200, `${out.mime}; charset=utf-8`, out.body);
    }
    const exec = /^\/macros\/s\/([\w-]+)\/exec$/.exec(u.pathname);
    if (!exec || (deployment !== null && exec[1] !== deployment)) return send(res, 404, "text/html", "<html><body>Sorry, unable to open the file at this time.</body></html>");
    if (state === "login") return redirect(res, `https://accounts.google.com/ServiceLogin?passive=1209600&continue=${encodeURIComponent(u.href)}&followup=${encodeURIComponent(u.href)}`);
    if (state === "unauthorized") return send(res, 403, "text/html; charset=utf-8", UNAUTHORIZED_PAGE);
    let out;
    try {
      out = req.method === "POST" ? gas.postText(body, req.headers["content-type"] ?? "") : gas.get(Object.fromEntries(u.searchParams));
    } catch (e) {
      return send(res, 200, "text/html; charset=utf-8", `<html><body>Error: ${String(e.message).replace(/[<>&]/g, "")}</body></html>`);
    }
    const key = randomUUID();
    outputs.set(key, out);
    redirect(res, `${echo ?? `http://${req.headers.host}`}/macros/echo?user_content_key=${key}`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    url: `${base}/macros/s/${deployment ?? "deployment-test-0001"}/exec`,
    setState: (s) => void (state = s),
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function send(res, status, type, body) {
  res.writeHead(status, { "Content-Type": type });
  res.end(body);
}

function redirect(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}
