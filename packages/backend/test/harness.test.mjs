// The fakes' contract: what the backend may rely on from them, and the ES2019 surface.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { claims, fakeGoogle } from "./fake-google.mjs";
import { startFakeWebapp, UNAUTHORIZED_PAGE } from "./fake-webapp.mjs";
import { createGas } from "./harness/index.mjs";

const PROBE = `
var counter = 0;
function bump() { counter++; return counter; }
function doGet(e) { return ContentService.createTextOutput(JSON.stringify({ q: e.parameter.q || null, n: bump() })).setMimeType(ContentService.MimeType.JSON); }
function doPost(e) { return ContentService.createTextOutput(JSON.stringify({ echo: JSON.parse(e.postData.contents) })).setMimeType(ContentService.MimeType.JSON); }
`;
const gasWith = (code, o = {}) => createGas({ files: [{ name: "Probe.gs", code }], ...o });

describe("harness", () => {
  it("runs every request in a fresh execution with ES2019 built-ins only", () => {
    const gas = gasWith(PROBE);
    assert.equal(gas.get().json.n, 1);
    assert.equal(gas.get().json.n, 1, "globals do not survive a request");
    for (const expr of ["[1].at", "Object.hasOwn", "''.replaceAll", "this.BigInt", "Promise.any", "[].toSorted"]) assert.equal(gas.evaluate(`typeof (${expr})`), "undefined", expr);
    assert.equal(gas.evaluate("typeof process + typeof require + typeof Buffer"), "undefinedundefinedundefined");
  });

  it("keeps the sheet, properties and cache across requests, with cache expiry on the script clock", () => {
    const gas = gasWith("function put() { CacheService.getScriptCache().put('k', 'v', 60); PropertiesService.getScriptProperties().setProperty('p', 1); }");
    gas.run("put");
    assert.equal(gas.stores.script.p, "1");
    assert.equal(gas.evaluate("CacheService.getScriptCache().get('k')"), "v");
    gas.tick(61_000);
    assert.equal(gas.evaluate("CacheService.getScriptCache().get('k')"), null);
    assert.throws(() => gas.evaluate("CacheService.getScriptCache().put('big', new Array(102500).join('x'))"), /too large/);
  });

  it("writes cells the way Sheets reads strings: formulas, numbers, plain text and the apostrophe", () => {
    const gas = gasWith(`function write() {
      var s = SpreadsheetApp.getActiveSpreadsheet().insertSheet('t');
      s.getRange(1, 1, 1, 4).setValues([['=1+1', '010', "'=1+1", 'text']]);
      s.getRange(2, 1, 1, 3).setNumberFormat('@').setValues([['=HYPERLINK("x")', '010', "'=1+1"]]);
    }`);
    gas.run("write");
    const t = gas.sheets.get("t");
    assert.deepEqual(t.getRange(1, 1, 1, 4).getFormulas()[0], ["=1+1", "", "", ""]);
    assert.deepEqual(t.cells[0].slice(1), [10, "=1+1", "text"]);
    // Real Sheets (2026-12-06): "@" keeps "010" but not "=" from becoming a formula; the apostrophe does.
    assert.deepEqual(t.getRange(2, 1, 1, 3).getFormulas()[0], ['=HYPERLINK("x")', "", ""]);
    assert.deepEqual(t.cells[1].slice(1, 3), ["010", "=1+1"]);
  });

  it("signs HMAC-SHA256 like Node, as signed bytes", () => {
    const gas = gasWith("");
    const bytes = gas.evaluate("Utilities.computeHmacSha256Signature('payload', 'key')");
    assert.deepEqual(Buffer.from(bytes.map((b) => b & 255)).toString("hex"), createHmac("sha256", "key").update("payload").digest("hex"));
    assert.ok(bytes.some((b) => b < 0));
    // Without a charset real Apps Script reads strings as ISO-8859-1 with "?" for the rest (2026-12-06).
    const hex = (expr) => Buffer.from(gas.evaluate(expr).map((b) => b & 255)).toString("hex");
    assert.equal(hex("Utilities.computeHmacSha256Signature('본문 ✓', '키')"), createHmac("sha256", "?").update("?? ?").digest("hex"));
    assert.equal(hex("Utilities.computeHmacSha256Signature('본문 ✓', '키', Utilities.Charset.UTF_8)"), createHmac("sha256", "키").update("본문 ✓").digest("hex"));
  });

  it("records menus, dialogs and prompt answers", () => {
    const gas = gasWith("function onOpen() { SpreadsheetApp.getUi().createMenu('M').addItem('Go', 'go').addToUi(); } function go() { var r = SpreadsheetApp.getUi().prompt('Name?'); SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput('<p>' + r.getResponseText() + '</p>'), 'Done'); }");
    gas.run("onOpen");
    assert.deepEqual(gas.ui.menus.M.map((i) => i.fn), ["go"]);
    gas.ui.answers.push({ button: "OK", text: "kim" });
    gas.run("go");
    assert.deepEqual(gas.ui.dialogs.at(-1), { title: "Done", html: "<p>kim</p>" });
  });

  it("fakes tokeninfo: known, unknown, expired and failing tokens", () => {
    let now = Date.now();
    const google = fakeGoogle({ now: () => now });
    const ok = google.sign(claims("a@example.com", "1"));
    const call = (t) => google.fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(t)}`);
    assert.equal(JSON.parse(call(ok).body).email, "a@example.com");
    assert.equal(call("forged").status, 400);
    google.set("down", 503);
    assert.equal(call("down").status, 503);
    now += 3_601_000;
    assert.equal(call(ok).status, 400);
  });
});

describe("fake web app", () => {
  it("answers through the googleusercontent-style redirect, and imitates the unapproved and private states", async () => {
    const app = await startFakeWebapp(gasWith(PROBE));
    try {
      assert.deepEqual(await (await fetch(`${app.url}?q=health`)).json(), { q: "health", n: 1 });
      const posted = await fetch(app.url, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ a: 1 }) });
      assert.deepEqual(await posted.json(), { echo: { a: 1 } });
      const raw = await fetch(app.url, { redirect: "manual" });
      assert.equal(raw.status, 302);
      assert.match(raw.headers.get("location"), /\/macros\/echo\?user_content_key=/);
      // The two PROV-4 states answer like the real web app did in M3 step B (fixtures/google-real.json).
      const real = JSON.parse(readFileSync(new URL("./fixtures/google-real.json", import.meta.url), "utf8")).web_app;
      app.setState("unauthorized");
      const page = await fetch(app.url, { redirect: "manual" });
      assert.equal(page.status, real.never_approved.status);
      assert.equal(page.headers.get("content-type"), real.never_approved.content_type);
      assert.equal(await page.text(), UNAUTHORIZED_PAGE);
      assert.ok(UNAUTHORIZED_PAGE.includes(`<title>${real.never_approved.title}</title>`));
      app.setState("login");
      const login = await fetch(app.url, { redirect: "manual" });
      assert.equal(login.status, real.access_not_anyone.status);
      assert.equal(new URL(login.headers.get("location")).pathname, new URL(real.access_not_anyone.location).pathname);
    } finally {
      await app.close();
    }
  });
});
