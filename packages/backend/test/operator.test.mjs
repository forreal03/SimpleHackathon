// The backend without participants (M3 step D): health, setup, the menu's connection codes and operator keys,
// signed operator requests and the chunked _config with its revision cache.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { BASE_SCOPES, manifest } from "../src/manifest.mjs";
import { backend, BUILT, codeFromDialog, connectOwner, signed, TAB, tabAt } from "./helpers.mjs";

const KIT = JSON.parse(await import("node:fs").then((fs) => fs.readFileSync(new URL("../../mcp/package.json", import.meta.url), "utf8"))).version;
const sha = (t) => createHash("sha256").update(t).digest("hex");
/** Values from inside the vm have that realm's prototypes; compare them as JSON. */
const plain = (v) => JSON.parse(JSON.stringify(v));

describe("health (BE-7, BE-8)", () => {
  it("answers anonymously with the kit, the script, the scopes, the self test and the files' sha256", () => {
    const gas = backend();
    const h = gas.get().json;
    assert.equal(h.ok, true);
    assert.equal(h.kit, KIT);
    assert.equal(h.script_id, "script-test-0001");
    assert.equal(h.config_revision, null);
    assert.deepEqual(h.missing_scopes, []);
    assert.deepEqual(h.secrets, { operator_keys: false });
    assert.equal(h.setup, false);
    assert.deepEqual(h.self_test, { ok: true, failures: [] });
    const sums = Object.fromEntries(BUILT.SHA256SUMS.trim().split("\n").map((l) => l.split("  ").reverse()));
    assert.deepEqual(h.sha256, { "Core.gs": sums["Core.gs"], "Rules.gs": sums["Rules.gs"] });
    for (const [name, hash] of Object.entries(sums)) assert.equal(sha(BUILT[name]), hash, name);
    assert.equal(JSON.stringify(h).includes("@"), false, "no email in the anonymous answer");
    assert.equal(gas.get({ action: "secrets" }).json.error, "not_found");
  });

  it("names the scopes the deployer has not granted", () => {
    const gas = backend({ scopes: [BASE_SCOPES[0]] });
    assert.deepEqual(gas.get().json.missing_scopes, BASE_SCOPES.slice(1));
  });
});

describe("setup and the sheet menu (PROV-5, BE-13)", () => {
  it("creates and protects the tabs and records the script, the same way twice", () => {
    const gas = backend();
    gas.run("onOpen");
    assert.deepEqual(plain(gas.ui.menus.SimpleHackathon.map((i) => i.fn)), ["menuConnect", "menuAddOperator", "menuRevokeOperator"]);
    const first = plain(gas.run("setup"));
    assert.deepEqual(first.created, ["Setup", "participants", "teams", "staff", "_config", "_results", "_log"]);
    assert.deepEqual(plain(gas.run("setup")).created, []);
    for (const name of ["_config", "_results", "_log", "Setup"]) {
      const p = gas.sheets.get(name).getProtections()[0];
      assert.equal(p.isWarningOnly(), false, name);
      assert.deepEqual(plain(p.getEditors()), [], name);
    }
    for (const name of ["participants", "teams", "staff"]) assert.equal(gas.sheets.get(name).getProtections()[0].isWarningOnly(), true, name);
    assert.deepEqual(gas.sheets.get("Setup").cells.slice(1, 3), [["script_id", "script-test-0001"], ["web_app_url", "https://script.google.com/macros/s/deployment-test-0001/exec"]]);
    assert.deepEqual(gas.ss.metadata.map((m) => m.key), ["shk.script_id", "shk.web_app_url"]);
    assert.equal(gas.get().json.setup, true);
  });
});

describe("connection codes and operator keys (SET-6)", () => {
  it("turns a code into a key once, within 10 minutes", () => {
    const gas = backend();
    gas.run("menuConnect");
    const code = codeFromDialog(gas);
    assert.equal(gas.stores.script.SHK_CODES.includes(code), false, "only the code's hash is stored");
    const op = gas.post({ action: "connect", code: `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase() }).json;
    assert.equal(op.ok, true);
    assert.match(op.operator, /^op-[0-9a-f]{8}$/);
    assert.match(op.key, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(op.sheet_id, "sheet-test-0001");
    assert.equal(gas.post({ action: "connect", code }).json.error, "bad_code", "used once");
    gas.ui.answers.push({ button: "OK", text: "진행팀 노트북" });
    gas.run("menuAddOperator");
    const late = codeFromDialog(gas);
    gas.tick(10 * 60 * 1000 + 1);
    assert.equal(gas.post({ action: "connect", code: late }).json.error, "bad_code", "expired");
    assert.equal(gas.get().json.secrets.operator_keys, true);
  });

  it("stops taking codes for 10 minutes after 20 wrong ones", () => {
    const gas = backend();
    gas.run("menuConnect");
    const code = codeFromDialog(gas);
    for (let i = 0; i < 20; i++) assert.equal(gas.post({ action: "connect", code: "AAAAAAAAAAAA" }).json.error, "bad_code");
    assert.equal(gas.post({ action: "connect", code }).json.error, "too_many");
  });
});

describe("operator requests (BE-5)", () => {
  it("accepts a signed request and refuses a bad signature, an old timestamp, a replay and a revoked key", () => {
    const gas = backend();
    const op = connectOwner(gas);
    assert.deepEqual(gas.post(signed(op, { type: "config_get" })).json, { ok: true, revision: null, config_hash: null, public_hash: null, tab: null });
    assert.equal(gas.post(signed(op, { type: "config_get" }, { key: "wrong" })).json.error, "unauthorized");
    assert.equal(gas.post(signed(op, { type: "config_get" }, { ts: Date.now() - 5 * 60 * 1000 - 1000 })).json.error, "clock");
    assert.equal(gas.post(signed(op, { type: "config_get" }, { ts: Date.now() + 4 * 60 * 1000 })).json.ok, true);
    const once = signed(op, { type: "config_get" });
    assert.equal(gas.post(once).json.ok, true);
    assert.equal(gas.post(once).json.error, "replay");
    const tampered = signed(op, { type: "config_get" });
    assert.equal(gas.post({ ...tampered, body: JSON.stringify({ type: "log_get" }) }).json.error, "unauthorized");
    assert.equal(gas.post(signed(op, { type: "drop_tables" })).json.error, "not_found");

    gas.ui.answers.push({ button: "OK", text: op.operator });
    gas.run("menuRevokeOperator");
    assert.match(gas.ui.alerts.at(-1), /폐기했습니다/);
    assert.equal(gas.post(signed(op, { type: "config_get" })).json.error, "unauthorized");
  });

  it("logs what operators did as plain text, even a label that looks like a formula", () => {
    const gas = backend();
    gas.run("setup");
    gas.ui.answers.push({ button: "OK", text: '=HYPERLINK("https://example.com")' });
    gas.run("menuAddOperator");
    const op = gas.post({ action: "connect", code: codeFromDialog(gas) }).json;
    const rows = gas.post(signed(op, { type: "log_get" })).json.rows;
    assert.deepEqual(rows.map((r) => [r.action, r.detail.label]), [["operator_add", '=HYPERLINK("https://example.com")']]);
    assert.deepEqual(gas.sheets.get("_log").getRange(2, 1, 1, 4).getFormulas()[0], ["", "", "", ""]);
  });
});

describe("_config (BE-2)", () => {
  it("writes a large config in chunks with the revision last, and drops the cached revision at once", () => {
    const gas = backend();
    const op = connectOwner(gas);
    const put = (tab) => gas.post(signed(op, { type: "config_put", tab })).json;
    assert.deepEqual(put(tabAt(1)), { ok: true, revision: 1 });
    assert.equal(gas.get().json.config_revision, 1);
    assert.ok(gas.cache.has("cfg:meta"), "cached after the first read");
    const big = tabAt(2, (c) => (c.event.name = "가".repeat(90000)));
    assert.deepEqual(put(big), { ok: true, revision: 2 });
    assert.equal(gas.get().json.config_revision, 2, "a new revision is read at once, not after the cache expires");
    const rows = gas.sheets.get("_config").cells;
    assert.deepEqual(rows[1], ["revision", "2", ""]);
    const chunks = rows.filter((r) => r[0] === "chunk");
    assert.ok(chunks.length >= 3 && chunks.every((r) => r[1].length <= 40000 && r[2] === "2"));
    const got = gas.post(signed(op, { type: "config_get" })).json;
    assert.equal(got.tab.config.event.name.length, 90000);
    assert.deepEqual(put(tabAt(1)).error, "stale_revision");
    assert.deepEqual(put(big), { ok: true, revision: 2, unchanged: true });
    assert.equal(put(tabAt(3, (c) => delete c.intake)).error, "E_CONFIG");
    assert.deepEqual(put(tabAt(3)), { ok: true, revision: 3 });
    assert.equal(gas.sheets.get("_config").cells.filter((r) => r[0] === "chunk").length, 1, "left-over chunks are cleared");
  });

  it("with expect, writes only over that revision and may go back one (MCP undoing a revision, CFG-6)", () => {
    const gas = backend();
    const op = connectOwner(gas);
    const put = (tab, expect) => gas.post(signed(op, { type: "config_put", tab, expect })).json;
    put(tabAt(1));
    assert.deepEqual(put(tabAt(2), 1), { ok: true, revision: 2 });
    assert.equal(put(tabAt(3), 1).error, "stale_revision", "another writer moved the sheet on");
    assert.equal(gas.get().json.config_revision, 2);
    assert.deepEqual(put(tabAt(1), 2), { ok: true, revision: 1 });
    assert.equal(gas.get().json.config_revision, 1, "the cache follows the step back at once");
    assert.equal(put(tabAt(1)).unchanged, true);
  });

  it("refuses to read a write in progress and serves the cached revision for 6 hours at most", () => {
    const gas = backend();
    const op = connectOwner(gas);
    gas.post(signed(op, { type: "config_put", tab: TAB }));
    assert.equal(gas.get().json.config_revision, 1);
    const sheet = gas.sheets.get("_config");
    sheet.getRange(2, 1, 1, 2).setValues([["revision", "2"]]);
    assert.equal(gas.get().json.config_revision, 1, "cached");
    gas.tick(6 * 60 * 60 * 1000 + 1);
    const h = gas.get().json;
    assert.equal(h.config_error, "config_in_progress");
    assert.equal(h.ok, false);
  });
});

describe("manifest and build (PROV-3, ADD-5, LEAN-4)", () => {
  it("runs as the deployer for anyone on V8, with add-on scopes only when they are on", () => {
    const base = manifest();
    assert.deepEqual(base.webapp, { executeAs: "USER_DEPLOYING", access: "ANYONE_ANONYMOUS" });
    assert.equal(base.runtimeVersion, "V8");
    assert.deepEqual(base.oauthScopes, BASE_SCOPES);
    assert.deepEqual(JSON.parse(BUILT["appsscript.json"]), base);
    assert.deepEqual(manifest({ addons: ["popular_vote", "team_finder"] }).oauthScopes, BASE_SCOPES);
    assert.deepEqual(manifest({ addons: ["mail", "upload"] }).oauthScopes.slice(3), ["https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/script.send_mail"]);
  });

  it("keeps Core.gs within 1,000 code lines", () => {
    const code = BUILT["Core.gs"].split("\n").filter((l) => l.trim() && !/^\s*(\/\/|\/\*|\*)/.test(l));
    assert.ok(code.length <= 1000, `Core.gs has ${code.length} code lines`);
  });
});
