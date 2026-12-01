// SimpleHackathon generic backend (SPEC 5.1, 14.5 BE). One code base for every event: what differs between events
// is the data in the _config tab (BE-1). Rules.gs (the core rules bundle, global SHK) decides schedules, intake and
// divisions; this file reads and writes the sheet, checks who is asking and answers as JSON.
//
// Requests: GET (anonymous) is the health check (BE-7). POST bodies are JSON sent as text/plain:
//   { action: "connect", code }                            one-time connection code -> operator key (SET-6)
//   { action: "op", operator, ts, nonce, body, sig }       operator request signed with HMAC-SHA256 (BE-5)
//   { action: "me" | "apply" | "update" | "cancel", id_token, nonce, payload }   participant request (BE-4, APP-7)
//
// Assumptions checked against real Apps Script in M3 step B are marked "B:".

/**
 * What the build knows: Build.gs (written by scripts/build.mjs) defines SHK_BUILD with the kit version, the sha256 of
 * Core.gs and Rules.gs as SHA256SUMS lists them (BE-8) and the manifest's scopes. Read at call time, so the order
 * Apps Script loads the files in does not matter.
 */
function build_() {
  return typeof SHK_BUILD !== "undefined" ? SHK_BUILD : { kit: "0.0.0-dev", backend: 1, schema: 1, core: null, rules: null, scopes: null };
}

var TAB = { config: "_config", results: "_results", log: "_log", setup: "Setup", participants: "participants", teams: "teams", staff: "staff" };
/** Tabs only the backend writes (BE-13): staff can open them but not edit. */
var BACKEND_ONLY = [TAB.config, TAB.results, TAB.log];
/** Data tabs staff may edit by hand after a warning (BE-13). */
var DATA_TABS = [TAB.participants, TAB.teams, TAB.staff];
var HEADERS = {
  _config: ["key", "value", "revision"],
  _results: ["key", "value"],
  _log: ["at", "actor", "action", "detail"],
  Setup: ["key", "value"],
  participants: ["email", "status", "track", "answers", "consents", "applied_at", "updated_at", "nonce", "sub"],
  teams: ["team", "track", "name", "members", "updated_at"],
  staff: ["email", "role", "tracks", "added_at"],
};
/** Scopes the backend needs without add-ons (PROV-3); the manifest generator (src/manifest.mjs) holds the same list. */
var BASE_SCOPES = ["https://www.googleapis.com/auth/spreadsheets.currentonly", "https://www.googleapis.com/auth/script.external_request", "https://www.googleapis.com/auth/script.container.ui"];

var CODE_TTL_MS = 10 * 60 * 1000;
var CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
/** Wrong connection codes allowed per 10 minutes before every exchange is refused for the rest of the window. */
var CODE_FAILURES = 20;
var CLOCK_SKEW_MS = 5 * 60 * 1000;
/** Nonces are remembered a little longer than the window a timestamp is accepted in (BE-5). */
var NONCE_TTL_S = 15 * 60;
var CONFIG_CHUNK = 40000;
var CONFIG_MAX_CHUNKS = 50;
var CACHE_CHUNK = 30000;
var CACHE_TTL_S = 6 * 60 * 60;

// ── responses ─────────────────────────────────────────────────────────────────────────────────

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

/** An error the caller can act on: a stable code and a short message, never a stack or another person's value. */
function Refusal(code, message) {
  this.code = code;
  this.message = message;
}

function fail_(code, message) {
  throw new Refusal(code, message);
}

function answer_(run) {
  try {
    return json_(run());
  } catch (e) {
    if (e instanceof Refusal) return json_({ ok: false, error: e.code, message: e.message });
    if (e && e.code && e.detail) return json_({ ok: false, error: e.code, message: String(e.detail[1] || e.message) });
    console.error(e && e.stack ? e.stack : e);
    return json_({ ok: false, error: "internal", message: "백엔드에서 처리하지 못한 오류가 났습니다. 운영진에게 알려 주세요." });
  }
}

function doGet(e) {
  return answer_(function () {
    var action = (e && e.parameter && e.parameter.action) || "health";
    if (action !== "health") fail_("not_found", "모르는 요청입니다.");
    return health_();
  });
}

function doPost(e) {
  return answer_(function () {
    var body = parseJson_(e && e.postData ? e.postData.contents : "");
    if (!body || typeof body !== "object" || Array.isArray(body)) fail_("bad_request", "요청 본문은 JSON 객체여야 합니다.");
    if (body.action === "connect") return connect_(body);
    if (body.action === "op") return operatorRequest_(body);
    if (["me", "apply", "update", "cancel"].indexOf(body.action) >= 0) return participantRequest_(body);
    return fail_("not_found", "모르는 요청입니다.");
  });
}

// ── small helpers ─────────────────────────────────────────────────────────────────────────────

function parseJson_(text) {
  try {
    return JSON.parse(String(text));
  } catch (err) {
    return null;
  }
}

function props_() {
  return PropertiesService.getScriptProperties();
}

function cache_() {
  return CacheService.getScriptCache();
}

function readJsonProp_(key, fallback) {
  var v = parseJson_(props_().getProperty(key));
  return v === null ? fallback : v;
}

function hex_(bytes) {
  return bytes.map(function (b) { return ("0" + (b & 255).toString(16)).slice(-2); }).join("");
}

function sha256_(text) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8));
}

/** base64url without padding, as Node's digest("base64url") writes it. */
function b64url_(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, "");
}

/** Random bytes from two v4 UUIDs (244 random bits) through SHA-256. */
function randomBytes_() {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid(), Utilities.Charset.UTF_8);
}

/** Compares two strings in time that does not depend on where they differ. */
function sameText_(a, b) {
  a = String(a);
  b = String(b);
  var diff = a.length ^ b.length;
  for (var i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function withLock_(run) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) fail_("busy", "요청이 몰려 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
  try {
    return run();
  } finally {
    lock.releaseLock();
  }
}

function sheet_(name) {
  return SpreadsheetApp.getActive().getSheetByName(name);
}

/** Appends one row as plain text: the row is formatted "@" first, so "=..." stays text (BE-11). B: "@" before setValues. */
function appendText_(sheet, values) {
  var row = sheet.getLastRow() + 1;
  var range = sheet.getRange(row, 1, 1, values.length);
  range.setNumberFormat("@");
  range.setValues([values.map(function (v) { return v === null || v === undefined ? "" : String(v); })]);
  return row;
}

function log_(actor, action, detail) {
  var sheet = sheet_(TAB.log);
  if (sheet) appendText_(sheet, [new Date().toISOString(), actor, action, detail === undefined ? "" : JSON.stringify(detail)]);
}

// ── health (BE-7, BE-8, PROV-4) ───────────────────────────────────────────────────────────────

function health_() {
  var config = null;
  var configError = null;
  try {
    config = config_();
  } catch (e) {
    configError = e instanceof Refusal ? e.code : "config_unreadable";
  }
  var modules = [];
  if (config) for (var m in config.config.modules) if (config.config.modules[m] === true) modules.push(m);
  var self = SHK.selfTest();
  return {
    ok: self.ok && configError === null,
    kit: build_().kit,
    backend: build_().backend,
    modules: modules,
    schema: build_().schema,
    script_id: ScriptApp.getScriptId(),
    config_revision: config ? config.revision : null,
    missing_scopes: missingScopes_(),
    secrets: { operator_keys: Object.keys(operators_()).length > 0 },
    setup: !!sheet_(TAB.config),
    sha256: { "Core.gs": build_().core, "Rules.gs": build_().rules },
    self_test: self,
    config_error: configError,
  };
}

/** Manifest scopes the deployer has not granted yet. B: getAuthorizedScopes() in an anonymous web app execution. */
function missingScopes_() {
  var info = ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL);
  if (typeof info.getAuthorizedScopes !== "function") return info.getAuthorizationStatus() === ScriptApp.AuthorizationStatus.REQUIRED ? ["unknown"] : [];
  var granted = info.getAuthorizedScopes() || [];
  return requiredScopes_().filter(function (s) { return granted.indexOf(s) < 0; });
}

/** The manifest's scopes: the build writes them into Build.gs; without a build, the base set. */
function requiredScopes_() {
  return build_().scopes || BASE_SCOPES;
}

// ── setup and the sheet menu (PROV-5, SET-6, BE-13) ───────────────────────────────────────────

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("SimpleHackathon")
    .addItem("연결", "menuConnect")
    .addItem("운영자 추가", "menuAddOperator")
    .addItem("운영자 폐기", "menuRevokeOperator")
    .addToUi();
}

/** Creates and protects the tabs and records where this backend lives. Safe to run again. */
function setup() {
  var ss = SpreadsheetApp.getActive();
  var created = [];
  [TAB.setup, TAB.participants, TAB.teams, TAB.staff, TAB.config, TAB.results, TAB.log].forEach(function (name) {
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
      created.push(name);
    }
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, HEADERS[name].length).setValues([HEADERS[name]]);
      sheet.setFrozenRows(1);
    }
    if (sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).length === 0) protectTab_(sheet, name);
  });
  var url = ScriptApp.getService().getUrl();
  var setupTab = ss.getSheetByName(TAB.setup);
  var rows = [["script_id", ScriptApp.getScriptId()], ["web_app_url", url || ""], ["kit", build_().kit], ["backend", String(build_().backend)]];
  setupTab.getRange(2, 1, rows.length, 2).setNumberFormat("@").setValues(rows);
  setMetadata_(ss, "shk.script_id", ScriptApp.getScriptId());
  if (url) setMetadata_(ss, "shk.web_app_url", url);
  return { created: created, script_id: ScriptApp.getScriptId(), web_app_url: url || null };
}

function protectTab_(sheet, name) {
  var p = sheet.protect().setDescription("SimpleHackathon: " + (BACKEND_ONLY.indexOf(name) >= 0 ? "백엔드만 씁니다" : "고치기 전에 확인하세요"));
  if (BACKEND_ONLY.indexOf(name) >= 0 || name === TAB.setup) {
    p.removeEditors(p.getEditors());
    if (p.canDomainEdit()) p.setDomainEdit(false);
  } else {
    p.setWarningOnly(true);
  }
}

function setMetadata_(ss, key, value) {
  var found = ss.getDeveloperMetadata().filter(function (m) { return m.getKey() === key; });
  if (found.length) found[0].setValue(value);
  else ss.addDeveloperMetadata(key, value);
}

function menuConnect() {
  setup();
  showCode_("owner");
}

function menuAddOperator() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt("운영자 추가", "이 운영자를 알아볼 이름(예: 진행팀 노트북)을 적어 주세요. 이름은 기록에만 씁니다.", ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  showCode_(String(r.getResponseText() || "").trim().slice(0, 60) || "operator");
}

function menuRevokeOperator() {
  var ui = SpreadsheetApp.getUi();
  var ops = operators_();
  var ids = Object.keys(ops);
  if (!ids.length) {
    ui.alert("운영자 폐기", "연결된 운영자가 없습니다.", ui.ButtonSet.OK);
    return;
  }
  var list = ids.map(function (id) { return id + "  " + ops[id].label + "  (" + ops[id].created.slice(0, 10) + ")"; }).join("\n");
  var r = ui.prompt("운영자 폐기", "폐기할 운영자의 id를 적어 주세요. 그 운영자의 키는 바로 쓸 수 없게 됩니다.\n\n" + list, ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var id = String(r.getResponseText() || "").trim();
  var gone = withLock_(function () {
    var now = operators_();
    if (!now[id]) return false;
    delete now[id];
    props_().setProperty("SHK_OPERATORS", JSON.stringify(now));
    return true;
  });
  if (gone) log_("owner", "operator_revoke", { operator: id });
  ui.alert("운영자 폐기", gone ? id + "의 키를 폐기했습니다." : id + "라는 운영자가 없습니다.", ui.ButtonSet.OK);
}

// ── connection codes and operator keys (SET-6) ────────────────────────────────────────────────

function operators_() {
  return readJsonProp_("SHK_OPERATORS", {});
}

/** A new 12-character code, valid 10 minutes and once. Only its hash is stored. */
function newCode_(label) {
  var bytes = randomBytes_();
  var code = "";
  for (var i = 0; i < 12; i++) code += CODE_ALPHABET.charAt((bytes[i] & 255) % CODE_ALPHABET.length);
  withLock_(function () {
    var codes = liveCodes_();
    codes[sha256_(code)] = { label: label, until: Date.now() + CODE_TTL_MS };
    props_().setProperty("SHK_CODES", JSON.stringify(codes));
  });
  return code;
}

function liveCodes_() {
  var codes = readJsonProp_("SHK_CODES", {});
  var now = Date.now();
  for (var h in codes) if (!(codes[h].until > now)) delete codes[h];
  return codes;
}

function showCode_(label) {
  var code = newCode_(label);
  var html = HtmlService.createHtmlOutput(
    '<p style="font-family:sans-serif">설정 마법사에 이 연결 코드를 적어 주세요. 10분 동안 한 번만 쓸 수 있습니다.</p>' +
      '<p style="font:600 28px monospace;letter-spacing:3px">' + code.slice(0, 4) + "-" + code.slice(4, 8) + "-" + code.slice(8) + "</p>",
  )
    .setWidth(420)
    .setHeight(180);
  SpreadsheetApp.getUi().showModalDialog(html, "SimpleHackathon 연결 코드");
}

/** Exchanges a connection code for a new operator key. The key is shown here once and never again. */
function connect_(body) {
  var code = String(body.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return withLock_(function () {
    var failures = Number(cache_().get("connect_failures") || 0);
    if (failures >= CODE_FAILURES) fail_("too_many", "틀린 연결 코드가 많아 10분 동안 연결을 받지 않습니다.");
    var codes = liveCodes_();
    var hash = sha256_(code);
    var entry = code.length === 12 ? codes[hash] : null;
    if (!entry) {
      cache_().put("connect_failures", String(failures + 1), 600);
      fail_("bad_code", "연결 코드가 맞지 않거나 10분이 지났습니다. 시트 메뉴에서 새 코드를 받아 주세요.");
    }
    delete codes[hash];
    props_().setProperty("SHK_CODES", JSON.stringify(codes));
    var id = "op-" + hex_(randomBytes_()).slice(0, 8);
    var key = b64url_(randomBytes_());
    var ops = operators_();
    ops[id] = { label: entry.label, key: key, created: new Date().toISOString() };
    props_().setProperty("SHK_OPERATORS", JSON.stringify(ops));
    log_("owner", "operator_add", { operator: id, label: entry.label });
    return { ok: true, operator: id, key: key, script_id: ScriptApp.getScriptId(), sheet_id: SpreadsheetApp.getActive().getId(), kit: build_().kit };
  });
}

// ── operator requests (BE-5) ──────────────────────────────────────────────────────────────────

/** The text an operator signs: operator, timestamp, nonce and the body text, one per line. */
function signedText_(r) {
  return [r.operator, r.ts, r.nonce, r.body].join("\n");
}

function operatorRequest_(r) {
  if (typeof r.operator !== "string" || typeof r.body !== "string" || typeof r.sig !== "string" || typeof r.nonce !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(r.nonce)) {
    fail_("bad_request", "운영자 요청에는 operator, ts, nonce, body, sig가 있어야 합니다.");
  }
  var op = operators_()[r.operator];
  if (!op) fail_("unauthorized", "모르는 운영자이거나 폐기된 키입니다.");
  var want = b64url_(Utilities.computeHmacSha256Signature(signedText_(r), op.key));
  if (!sameText_(want, r.sig)) fail_("unauthorized", "서명이 맞지 않습니다.");
  if (typeof r.ts !== "number" || Math.abs(Date.now() - r.ts) > CLOCK_SKEW_MS) fail_("clock", "요청 시각이 백엔드 시각과 5분 넘게 다릅니다. PC 시계를 맞춰 주세요.");
  var nonceKey = "nonce:" + r.operator + ":" + r.nonce;
  if (cache_().get(nonceKey) !== null) fail_("replay", "이미 받은 요청입니다.");
  cache_().put(nonceKey, "1", NONCE_TTL_S);
  var body = parseJson_(r.body);
  if (!body || typeof body.type !== "string") fail_("bad_request", "body는 type이 있는 JSON이어야 합니다.");
  var handler = OPERATOR_HANDLERS[body.type];
  if (!handler) fail_("not_found", "모르는 운영자 요청입니다: " + body.type);
  return handler(body, r.operator);
}

var OPERATOR_HANDLERS = {
  config_get: function () {
    var c = config_();
    return { ok: true, revision: c ? c.revision : null, config_hash: c ? c.config_hash : null, public_hash: c ? c.public_hash : null, tab: c };
  },
  config_put: function (body, operator) {
    return putConfig_(body.tab, operator);
  },
  log_get: function (body) {
    var sheet = sheet_(TAB.log);
    var limit = Math.max(1, Math.min(200, Number(body.limit) || 50));
    if (!sheet || sheet.getLastRow() < 2) return { ok: true, rows: [] };
    var from = Math.max(2, sheet.getLastRow() - limit + 1);
    var rows = sheet.getRange(from, 1, sheet.getLastRow() - from + 1, 4).getValues();
    return { ok: true, rows: rows.map(function (x) { return { at: String(x[0]), actor: String(x[1]), action: String(x[2]), detail: parseJson_(x[3]) }; }) };
  },
};

// ── _config (BE-2) ────────────────────────────────────────────────────────────────────────────
// Layout: header, then ["revision", n], ["config_hash", h], ["public_hash", h], ["chunks", k], then k rows
// ["chunk", text, n]. Chunks are written first and the revision row last, so a reader that sees a revision whose
// chunks do not all carry it is reading a write in progress and refuses that read.

function putConfig_(tab, operator) {
  var shaped = SHK.readConfigShape(tab);
  var text = JSON.stringify(shaped);
  var chunks = [];
  for (var i = 0; i < text.length; i += CONFIG_CHUNK) chunks.push(text.slice(i, i + CONFIG_CHUNK));
  if (chunks.length > CONFIG_MAX_CHUNKS) fail_("too_large", "설정이 너무 큽니다.");
  return withLock_(function () {
    var sheet = sheet_(TAB.config);
    if (!sheet) fail_("not_set_up", "시트 메뉴 SimpleHackathon › 연결로 백엔드를 먼저 준비해 주세요.");
    // The head rows alone: a write that stopped halfway must not block the next one.
    var head = sheet.getLastRow() >= 3 ? sheet.getRange(2, 1, 2, 2).getValues() : [];
    var revision = head.length && head[0][0] === "revision" ? Number(head[0][1]) : 0;
    var hash = head.length && head[1][0] === "config_hash" ? String(head[1][1]) : null;
    if (revision === shaped.revision && hash === shaped.config_hash) return { ok: true, revision: revision, unchanged: true };
    if (shaped.revision <= revision) fail_("stale_revision", "백엔드에 revision " + revision + "이 이미 있습니다. 새 계획을 만들어 주세요.");
    var rows = [["config_hash", shaped.config_hash, ""], ["public_hash", shaped.public_hash, ""], ["chunks", String(chunks.length), ""]].concat(
      chunks.map(function (c) { return ["chunk", c, String(shaped.revision)]; }),
    );
    var last = sheet.getLastRow();
    if (last > rows.length + 2) sheet.getRange(rows.length + 3, 1, last - rows.length - 2, 3).clearContent();
    sheet.getRange(3, 1, rows.length, 3).setNumberFormat("@").setValues(rows);
    sheet.getRange(2, 1, 1, 3).setNumberFormat("@").setValues([["revision", String(shaped.revision), ""]]);
    cache_().remove("cfg:meta");
    log_(operator, "config_put", { revision: shaped.revision, config_hash: shaped.config_hash });
    return { ok: true, revision: shaped.revision };
  });
}

/** The tab as written, or null when there is none; refuses a write in progress and a tab of the wrong shape. */
function readConfigSheet_(sheet) {
  if (sheet.getLastRow() < 2) return null;
  var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getValues();
  if (rows[0][0] !== "revision" || rows[0][1] === "") return null;
  var revision = String(rows[0][1]);
  var count = Number(rows[3] && rows[3][0] === "chunks" ? rows[3][1] : NaN);
  var chunks = rows.slice(4, 4 + count);
  if (!(count > 0) || chunks.length !== count || chunks.some(function (c) { return c[0] !== "chunk" || String(c[2]) !== revision; })) {
    fail_("config_in_progress", "설정을 쓰는 중이거나 _config 탭이 손상되었습니다. 잠시 뒤 다시 시도해 주세요.");
  }
  var tab = parseJson_(chunks.map(function (c) { return String(c[1]); }).join(""));
  return SHK.readConfigShape(tab);
}

/** The current config tab, from the cache when its revision is there (up to 6 hours), else from the sheet. */
function config_() {
  var cache = cache_();
  var meta = parseJson_(cache.get("cfg:meta"));
  if (meta && meta.parts > 0) {
    var keys = [];
    for (var i = 0; i < meta.parts; i++) keys.push("cfg:" + meta.revision + ":" + i);
    var got = cache.getAll(keys);
    if (keys.every(function (k) { return typeof got[k] === "string"; })) return SHK.readConfigShape(parseJson_(keys.map(function (k) { return got[k]; }).join("")));
  }
  var sheet = sheet_(TAB.config);
  var tab = sheet ? readConfigSheet_(sheet) : null;
  if (!tab) return null;
  var text = JSON.stringify(tab);
  var parts = {};
  var n = 0;
  for (var j = 0; j < text.length; j += CACHE_CHUNK) parts["cfg:" + tab.revision + ":" + n++] = text.slice(j, j + CACHE_CHUNK);
  try {
    cache.putAll(parts, CACHE_TTL_S);
    cache.put("cfg:meta", JSON.stringify({ revision: tab.revision, parts: n }), CACHE_TTL_S);
  } catch (err) {
    // a cache that refuses (size, quota) only costs a sheet read next time
  }
  return tab;
}

// ── participants (BE-4, BE-9, BE-11, APP-4, APP-7) ────────────────────────────────────────────
// The public address takes anyone's request, so asking Google about a token is rationed (ported from the forms
// backend): a token is first checked for free (shape, this site, not expired), a token Google refused is
// remembered, and refused checks are capped per minute so junk cannot spend the UrlFetch quota.

var VERIFY = { rejectedSeconds: 600, refusalsPerMinute: 10 };
var P = { email: 0, status: 1, track: 2, answers: 3, consents: 4, applied_at: 5, updated_at: 6, nonce: 7, sub: 8 };

function participantRequest_(body) {
  var config = config_();
  var clientId = config && config.config.site && config.config.site.google_client_id;
  if (!config || !clientId) fail_("not_ready", "아직 신청을 받을 준비가 되지 않았습니다. 운영진에게 알려 주세요.");
  var busy = { value: false };
  var claims = verifyIdToken_(body.id_token, clientId, busy);
  if (!claims) fail_(busy.value ? "busy" : "auth_failed", busy.value ? "로그인 확인이 몰려 있습니다. 1분 뒤 다시 시도해 주세요." : "Google 로그인을 확인하지 못했습니다. 다시 로그인해 주세요.");
  var who = { email: String(claims.email).toLowerCase(), sub: String(claims.sub), hd: claims.hd ? String(claims.hd) : null };
  if (body.action === "me") return me_(config, who);
  if (typeof body.nonce !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(body.nonce)) fail_("bad_request", "요청에 nonce가 있어야 합니다.");
  var payload = body.payload && typeof body.payload === "object" && !Array.isArray(body.payload) ? body.payload : {};
  var onceKey = "once:" + who.sub + ":" + body.nonce;
  var seen = parseJson_(cache_().get(onceKey));
  if (seen) return seen;
  var result = withLock_(function () {
    return { apply: apply_, update: apply_, cancel: cancel_ }[body.action](config, who, payload, body.nonce, body.action);
  });
  try {
    cache_().put(onceKey, JSON.stringify(result), 600);
  } catch (err) {
    // the nonce column of the row still stops a repeat of the same apply
  }
  return result;
}

/** Google's answer for a token, or null. busy.value is set when the per-minute cap kept it from being asked. */
function verifyIdToken_(token, clientId, busy) {
  if (typeof token !== "string" || token.length > 4096 || !claimsFit_(unverifiedClaims_(token), clientId)) return null;
  var cache = cache_();
  var key = sha256_(token);
  var hit = parseJson_(cache.get("tok:" + key));
  if (hit) return hit;
  if (cache.get("bad:" + key)) return null;
  var refusals = "refused:" + Math.floor(Date.now() / 60000);
  if (Number(cache.get(refusals) || 0) >= VERIFY.refusalsPerMinute) {
    busy.value = true;
    return null;
  }
  var res = UrlFetchApp.fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(token), { muteHttpExceptions: true });
  var code = res.getResponseCode();
  var claims = code === 200 ? parseJson_(res.getContentText()) : null;
  if (!claimsFit_(claims, clientId)) {
    // A token Google answered about is remembered; a Google outage (5xx) is not the token's fault. B: tokeninfo codes.
    if (code === 200 || code === 400) cache.put("bad:" + key, "1", VERIFY.rejectedSeconds);
    cache.put(refusals, String(Number(cache.get(refusals) || 0) + 1), 120);
    return null;
  }
  var left = Math.floor(Number(claims.exp) - Date.now() / 1000) - 30;
  if (left > 0) cache.put("tok:" + key, JSON.stringify(claims), Math.min(left, 300));
  return claims;
}

/** A token for this site from Google, for a verified email, not expired (aud, iss, email_verified, exp). */
function claimsFit_(p, clientId) {
  if (!p || typeof p !== "object" || p.aud !== clientId) return false;
  if (p.iss !== "accounts.google.com" && p.iss !== "https://accounts.google.com") return false;
  if (String(p.email_verified) !== "true" || typeof p.email !== "string" || !p.email || typeof p.sub !== "string" || !p.sub) return false;
  return Number(p.exp) * 1000 >= Date.now();
}

/** The JWT payload read without the signature (never trusted alone), or null when it is not a JWT. */
function unverifiedClaims_(token) {
  var parts = token.split(".");
  if (parts.length !== 3 || !parts.every(function (x) { return /^[A-Za-z0-9_-]+$/.test(x); })) return null;
  var b64 = parts[1];
  while (b64.length % 4) b64 += "=";
  try {
    var p = parseJson_(Utilities.newBlob(Utilities.base64DecodeWebSafe(b64)).getDataAsString());
    return p && typeof p === "object" && !Array.isArray(p) ? p : null;
  } catch (err) {
    return null;
  }
}

/** Recruiting by the server clock (BE-9), for a track when it has its own window. */
function recruitFor_(config, track) {
  var w = SHK.trackWindows(config.config, track).recruit;
  var now = Date.now();
  if (w.open !== null && now < SHK.isoToMs(w.open)) return "before";
  if (w.close !== null && now > SHK.isoToMs(w.close)) return "closed";
  return "open";
}

/** The account's row number and values in participants, or null. One account, one row (locked). */
function findRow_(who) {
  var sheet = sheet_(TAB.participants);
  if (!sheet) fail_("not_ready", "아직 신청을 받을 준비가 되지 않았습니다. 운영진에게 알려 주세요.");
  var last = sheet.getLastRow();
  if (last < 2) return { sheet: sheet, row: null, values: null };
  var rows = sheet.getRange(2, 1, last - 1, HEADERS.participants.length).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][P.sub]) === who.sub || String(rows[i][P.email]).toLowerCase() === who.email) return { sheet: sheet, row: i + 2, values: rows[i] };
  }
  return { sheet: sheet, row: null, values: null };
}

/** What the person may see of their own row. Nobody else's value is ever in an answer. */
function mine_(values) {
  return {
    status: String(values[P.status]),
    track: String(values[P.track]),
    answers: parseJson_(values[P.answers]) || {},
    consents: parseJson_(values[P.consents]) || {},
    applied_at: String(values[P.applied_at]),
    updated_at: String(values[P.updated_at]),
  };
}

function me_(config, who) {
  var found = findRow_(who);
  return { ok: true, email: who.email, recruit: recruitFor_(config, null), application: found.values ? mine_(found.values) : null };
}

function tracks_(config) {
  return Object.keys(config.config.tracks || {});
}

function apply_(config, who, payload, nonce, action) {
  var found = findRow_(who);
  var active = found.values && String(found.values[P.status]) !== "cancelled";
  if (action === "apply" && found.values && String(found.values[P.nonce]) === nonce) return { ok: true, application: mine_(found.values) };
  if (action === "apply" && active) fail_("already_applied", "이 계정으로 이미 신청했습니다. 고치려면 신청 수정을 쓰세요.");
  if (action === "update" && !active) fail_("not_found", "이 계정의 신청이 없습니다.");
  var tracks = tracks_(config);
  var track = payload.track === undefined && tracks.length === 1 ? tracks[0] : payload.track;
  if (tracks.indexOf(track) < 0) fail_("bad_request", "트랙을 골라 주세요: " + tracks.join(", "));
  var state = recruitFor_(config, track);
  if (state !== "open") fail_(state === "before" ? "not_open" : "closed", state === "before" ? "아직 신청 기간이 아닙니다." : "신청 기간이 끝났습니다.");
  var check = SHK.validateApplication(config.config.intake, {
    identity: { email: who.email, hosted_domain: who.hd },
    answers: payload.answers || {},
    accepted: payload.accepted || {},
    eligibility_override: null,
  });
  if (!check.ok) return { ok: false, error: "invalid", message: "신청서를 다시 확인해 주세요.", fields: check.errors, eligibility: check.eligibility };
  // The consent versions the person agreed to, as the config states them (APP-4).
  var consents = {};
  SHK.BUILTIN_CONSENTS.concat(config.config.intake.consents || []).forEach(function (c) { consents[c.key] = c.version; });
  var now = new Date().toISOString();
  var row = [who.email, "applied", track, JSON.stringify(check.values), JSON.stringify(consents), action === "update" ? found.values[P.applied_at] : now, now, nonce, who.sub];
  if (found.row) {
    found.sheet.getRange(found.row, 1, 1, row.length).setNumberFormat("@").setValues([row.map(String)]);
  } else {
    appendText_(found.sheet, row);
  }
  log_("participant", action, { track: track, dropped: check.dropped });
  return { ok: true, application: mine_(row) };
}

function cancel_(config, who, payload, nonce) {
  var found = findRow_(who);
  if (!found.values || String(found.values[P.status]) === "cancelled") fail_("not_found", "이 계정의 신청이 없습니다.");
  var state = recruitFor_(config, String(found.values[P.track]));
  if (state !== "open") fail_("closed", "신청 기간이 끝나 취소할 수 없습니다. 운영진에게 알려 주세요.");
  var row = found.values.map(String);
  row[P.status] = "cancelled";
  row[P.updated_at] = new Date().toISOString();
  row[P.nonce] = nonce;
  found.sheet.getRange(found.row, 1, 1, row.length).setNumberFormat("@").setValues([row]);
  log_("participant", "cancel", {});
  return { ok: true, application: mine_(row) };
}

