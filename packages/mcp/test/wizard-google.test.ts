// setup_wizard action google (SPEC 9.4 steps 5–7, SET-2, SET-3, SET-6): the one-time local page takes the sign-in
// client id and the sheet menu's connection code, exchanges the code with the (fake) backend and keeps the operator
// key out of every result. The backend is the built Core.gs in the Apps Script harness behind the fake web app.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync, rmSync, statSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { operatorRequest } from "../src/google/backend-client.js";
import { operatorKey, readBinding, writeBinding } from "../src/google/binding.js";
import { closeWizard } from "../src/setup/wizard.js";
import { startGoogleWizard } from "../src/google/wizard.js";
import { loadV2Event } from "../src/event/source.js";
import { fakeWebApp, WEB_APP } from "./google-fakes.js";
import { connectTo, exampleHome } from "./v2-helpers.js";

const EVENT = "example-2027";
const CLIENT_ID = "123456-example0123.apps.googleusercontent.com";
const get = (url: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    request(url, { headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    })
      .on("error", reject)
      .end();
  });
const stateOf = (html: string) => html.match(/name="state" value="([\w-]+)"/)![1]!;
const post = (url: string, form: Record<string, string>) => fetch(url, { method: "POST", body: new URLSearchParams(form) }).then(async (r) => ({ status: r.status, body: await r.text() }));

let home: string;
beforeEach(() => {
  home = exampleHome();
  process.env.HACKATHON_OPS_HOME = home;
  process.env.HACKATHON_OPS_NO_KEYCHAIN = "1";
});
afterEach(() => {
  closeWizard();
  delete process.env.HACKATHON_OPS_HOME;
  delete process.env.HACKATHON_OPS_NO_KEYCHAIN;
  rmSync(home, { recursive: true, force: true });
});

describe("setup_wizard action google", () => {
  it("guards the page like the GitHub one and saves the sign-in client id", async () => {
    const page = await startGoogleWizard(EVENT, "e2e");
    const url = new URL(page.url);
    expect(url.hostname).toBe("127.0.0.1");
    const html = (await get(page.url)).body;
    expect(html).toContain("https://console.cloud.google.com/auth/clients");
    expect(html).toContain("npx -y @google/clasp@3.4.1 login");
    expect(html).toContain('name="web_app_url"'); // no backend yet: a Tier 0 backend gives its address here
    expect((await get(page.url, { host: `localhost:${url.port}` })).status).toBe(404);
    expect((await get(`http://127.0.0.1:${url.port}/wrong/`)).status).toBe(404);

    const state = stateOf(html);
    expect((await post(`${page.url}client`, { state: "forged", client_id: CLIENT_ID })).status).toBe(400);
    expect((await post(`${page.url}client`, { state, client_id: "not-a-client-id" })).status).toBe(400);
    expect((await post(`${page.url}client`, { state, client_id: CLIENT_ID })).status).toBe(200);
    expect(JSON.parse(readFileSync(path.join(home, "config.json"), "utf8"))).toEqual({ google: { client_id: CLIENT_ID } });
    // Also into the event's config (comments kept), where event_plan publishes it to _config and event.json (SPEC 9.4).
    const yaml = readFileSync(path.join(home, "events", EVENT, "event.yaml"), "utf8");
    // Plain string search, not a RegExp built from the id, so no character of the id needs escaping.
    expect(yaml).toContain("site:");
    expect(yaml.slice(yaml.indexOf("site:"))).toContain(`google_client_id: ${CLIENT_ID}`);
    expect(yaml).toContain("# 대회 설정 예시");
    expect(loadV2Event(EVENT).config?.site).toMatchObject({ google_client_id: CLIENT_ID });
    expect((await get(page.url)).status).toBe(200); // still open for the code
  });

  it("exchanges the connection code for a key kept out of the chat, and the key signs operator requests", async () => {
    const google = await fakeWebApp();
    try {
      writeBinding(EVENT, { provisioning_mode: "tier1", web_app_url: WEB_APP, script_id: "script-test-0001" });
      const page = await startGoogleWizard(EVENT, "e2e");
      const html = (await get(page.url)).body;
      expect(html).not.toContain('name="web_app_url"');
      const state = stateOf(html);

      expect((await post(`${page.url}connect`, { state, code: "ABCD-EFGH-JKMN" })).body).toMatch(/연결하지 못했습니다[\s\S]*bad_code/);
      const code = google.menuCode();
      const done = await post(`${page.url}connect`, { state, code: `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`.toLowerCase() });
      expect(done.status).toBe(200);
      expect(done.body).toMatch(/키를 secrets\.env[\s\S]*health 확인도 통과/);

      const binding = readBinding(EVENT)!;
      expect(binding).toMatchObject({ provisioning_mode: "tier1", web_app_url: WEB_APP, script_id: "script-test-0001", sheet_id: "sheet-test-0001", deployment_id: "AKfycb-test-deployment-0001" });
      const key = operatorKey(EVENT, "e2e")!;
      expect(key).toMatchObject({ operator: binding.operators!.e2e, from: "secrets.env" });
      expect(statSync(path.join(home, "secrets.env")).mode & 0o777).toBe(0o600);
      expect(done.body).not.toContain(key.key);
      expect(JSON.stringify(binding)).not.toContain(key.key);

      // The page is gone after one connection, and the key works for signed requests.
      await expect(get(page.url)).rejects.toThrow();
      expect(await operatorRequest(WEB_APP, key, { type: "config_get" })).toMatchObject({ ok: true, revision: null });

      // setup_status reports the key's place, never the key.
      process.env.HACKATHON_OPS_OPERATOR = "e2e";
      const { call, restore } = await connectTo(home);
      try {
        const status = await call("setup_status", {});
        expect(status.json.events[0].backend).toEqual({ provisioning_mode: "tier1", web_app_url: true, script_id: true, operator_key: "secrets.env" });
        expect(status.text).not.toContain(key.key);
      } finally {
        restore();
        delete process.env.HACKATHON_OPS_OPERATOR;
      }
    } finally {
      await google.close();
    }
  });

  it("binds a Tier 0 backend from its address, and refuses a code from another backend", async () => {
    const google = await fakeWebApp();
    try {
      const page = await startGoogleWizard(EVENT, "e2e");
      const state = stateOf((await get(page.url)).body);
      expect((await post(`${page.url}connect`, { state, web_app_url: "https://evil.example.com/exec", code: google.menuCode() })).status).toBe(400);
      const ok = await post(`${page.url}connect`, { state, web_app_url: WEB_APP, code: google.menuCode() });
      expect(ok.status).toBe(200);
      expect(readBinding(EVENT)).toMatchObject({ provisioning_mode: "tier0", web_app_url: WEB_APP, script_id: "script-test-0001", deployment_id: "AKfycb-test-deployment-0001" });

      writeBinding(EVENT, { script_id: "script-other" });
      const again = await startGoogleWizard(EVENT, "second");
      const refused = await post(`${again.url}connect`, { state: stateOf((await get(again.url)).body), code: google.menuCode() });
      expect(refused.status).toBe(409);
      expect(operatorKey(EVENT, "second")).toBeNull();
    } finally {
      await google.close();
    }
  });
});
