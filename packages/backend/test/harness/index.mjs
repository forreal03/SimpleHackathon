// Runs Apps Script files (.gs) in a Node vm with small fakes of the Apps Script services, so the backend is tested
// without a Google account (SPEC 16, M3 plan section 4). Every request gets a fresh context with ES2019 built-ins
// only, like a new Apps Script execution; what persists between requests is what persists on Apps Script: the
// spreadsheet, the properties, the cache. The fakes copy the documented behaviour the backend relies on; where real
// Apps Script may differ, the difference is named next to the fake and checked against real responses in M3 step B.
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { es2019Context } from "../../../core/scripts/es2019.mjs";
import { FakeSpreadsheet } from "./sheets.mjs";

/** Apps Script returns bytes as signed numbers (-128..127). */
const signed = (buf) => [...buf].map((b) => (b > 127 ? b - 256 : b));
const toBuffer = (v) => (typeof v === "string" ? Buffer.from(v, "utf8") : Buffer.from(v.map((b) => b & 255)));
/**
 * A string given to Utilities' digest and HMAC functions without a charset: real Apps Script reads it as ISO-8859-1
 * and turns every other character into "?" (checked 2026-12-06, M3 step B), so a non-Latin text signs differently
 * from Node's UTF-8. With Utilities.Charset.UTF_8 it reads UTF-8.
 */
const textBytes = (v, charset) =>
  typeof v !== "string" || charset === "utf8" ? toBuffer(v) : Buffer.from([...v].map((ch) => (ch.charCodeAt(0) < 256 ? ch : "?")).join(""), "latin1");

/**
 * @param {object} o
 * @param {{ name: string, code?: string, path?: string }[]} o.files  script files in the order Apps Script loads them
 * @param {(url: string, params: object) => { status: number, body: string, headers?: object }} [o.fetch]  UrlFetchApp
 * @param {string} [o.prelude]  code run after the files in every new context (test switches)
 */
export function createGas({ files, fetch = () => ({ status: 404, body: "" }), prelude = "", props = {}, now = Date.now(), scriptId = "script-test-0001", url = "https://script.google.com/macros/s/deployment-test-0001/exec", user = "owner@example.com", scopes = null } = {}) {
  const sources = files.map((f) => ({ name: f.name, code: f.code ?? readFileSync(f.path, "utf8") }));
  const clock = { now };
  const ss = new FakeSpreadsheet("sheet-test-0001");
  const stores = { script: { ...props }, user: {}, document: {} };
  const cache = new Map();
  const fetched = [];
  const ui = { menus: {}, dialogs: [], alerts: [], answers: [] };
  const locks = { waits: 0, held: 0 };
  /** Scopes the deployer granted; null = every scope asked for. B: AuthorizationInfo.getAuthorizedScopes(). */
  const auth = { scopes };

  class FakeDate extends Date {
    constructor(...args) {
      if (args.length) super(...args);
      else super(clock.now);
    }
    static now() {
      return clock.now;
    }
  }

  const properties = (store) => ({
    getProperty: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setProperty(k, v) {
      store[k] = String(v);
      return this;
    },
    deleteProperty(k) {
      delete store[k];
      return this;
    },
    getProperties: () => ({ ...store }),
    setProperties(obj, deleteOthers) {
      if (deleteOthers) for (const k of Object.keys(store)) delete store[k];
      for (const [k, v] of Object.entries(obj)) store[k] = String(v);
      return this;
    },
    getKeys: () => Object.keys(store),
  });

  const scriptCache = {
    get(k) {
      const hit = cache.get(k);
      if (!hit || hit.until <= clock.now) return null;
      return hit.v;
    },
    // Documented limits: values up to 100 KB, keys up to 250 characters, at most 6 hours.
    put(k, v, seconds = 600) {
      if (String(k).length > 250) throw new Error("Argument too large: key");
      if (Buffer.byteLength(String(v)) > 100 * 1024) throw new Error("Argument too large: value");
      cache.set(k, { v: String(v), until: clock.now + Math.min(seconds, 21600) * 1000 });
    },
    remove: (k) => void cache.delete(k),
    getAll(keys) {
      const out = {};
      for (const k of keys) {
        const v = scriptCache.get(k);
        if (v !== null) out[k] = v;
      }
      return out;
    },
    putAll(values, seconds) {
      for (const [k, v] of Object.entries(values)) scriptCache.put(k, v, seconds);
    },
    removeAll: (keys) => keys.forEach((k) => cache.delete(k)),
  };

  const lock = () => ({
    waitLock() {
      locks.waits++;
      locks.held++;
    },
    tryLock() {
      locks.waits++;
      locks.held++;
      return true;
    },
    releaseLock() {
      if (locks.held > 0) locks.held--;
    },
    hasLock: () => locks.held > 0,
  });

  const textOutput = (content = "") => ({
    content,
    mime: "text/plain",
    setContent(c) {
      this.content = c;
      return this;
    },
    getContent() {
      return this.content;
    },
    append(c) {
      this.content += c;
      return this;
    },
    setMimeType(m) {
      this.mime = m;
      return this;
    },
    getMimeType() {
      return this.mime;
    },
  });
  const htmlOutput = (html = "") => ({
    content: html,
    mime: "text/html",
    title: "",
    getContent() {
      return this.content;
    },
    append(c) {
      this.content += c;
      return this;
    },
    setTitle(t) {
      this.title = t;
      return this;
    },
    setWidth() {
      return this;
    },
    setHeight() {
      return this;
    },
    setSandboxMode() {
      return this;
    },
    setXFrameOptionsMode() {
      return this;
    },
  });

  const services = {
    console: { log() {}, info() {}, warn() {}, error() {} },
    Logger: { log() {} },
    Date: FakeDate,
    PropertiesService: {
      getScriptProperties: () => properties(stores.script),
      getUserProperties: () => properties(stores.user),
      getDocumentProperties: () => properties(stores.document),
    },
    CacheService: { getScriptCache: () => scriptCache },
    LockService: { getScriptLock: lock, getUserLock: lock, getDocumentLock: lock },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      getActive: () => ss,
      ProtectionType: { SHEET: "SHEET", RANGE: "RANGE" },
      openById: (id) => {
        if (id !== ss.getId()) throw new Error("Requested entity was not found.");
        return ss;
      },
      flush() {},
      getUi: () => ({
        createMenu: (title) => {
          const items = [];
          return {
            addItem(caption, fn) {
              items.push({ caption, fn });
              return this;
            },
            addSeparator() {
              return this;
            },
            addToUi: () => void (ui.menus[title] = items),
          };
        },
        showModalDialog: (html, title) => void ui.dialogs.push({ title, html: html.getContent() }),
        showSidebar: (html) => void ui.dialogs.push({ title: html.title, html: html.getContent() }),
        alert: (...args) => {
          ui.alerts.push(args.filter((a) => typeof a === "string").join("\n"));
          return "OK";
        },
        prompt: (...args) => {
          ui.alerts.push(args.filter((a) => typeof a === "string").join("\n"));
          const answer = ui.answers.shift() ?? { button: "CANCEL", text: "" };
          return { getSelectedButton: () => answer.button, getResponseText: () => answer.text };
        },
        ButtonSet: { OK: "OK", OK_CANCEL: "OK_CANCEL", YES_NO: "YES_NO" },
        Button: { OK: "OK", CANCEL: "CANCEL", YES: "YES", NO: "NO", CLOSE: "CLOSE" },
      }),
    },
    HtmlService: { createHtmlOutput: htmlOutput, SandboxMode: { IFRAME: "IFRAME" }, XFrameOptionsMode: { ALLOWALL: "ALLOWALL", DEFAULT: "DEFAULT" } },
    ContentService: { createTextOutput: textOutput, MimeType: { JSON: "application/json", TEXT: "text/plain", JAVASCRIPT: "application/javascript" } },
    UrlFetchApp: {
      fetch(target, params = {}) {
        fetched.push(target);
        const res = fetch(target, params);
        if ((res.status < 200 || res.status >= 300) && !params.muteHttpExceptions) throw new Error(`Request failed for ${target} returned code ${res.status}`);
        return { getResponseCode: () => res.status, getContentText: () => res.body, getHeaders: () => res.headers ?? {} };
      },
    },
    ScriptApp: {
      getScriptId: () => scriptId,
      getService: () => ({ getUrl: () => url, isEnabled: () => true }),
      AuthMode: { NONE: "NONE", LIMITED: "LIMITED", FULL: "FULL" },
      AuthorizationStatus: { REQUIRED: "REQUIRED", NOT_REQUIRED: "NOT_REQUIRED" },
      getAuthorizationInfo: () => ({
        getAuthorizationStatus: () => (auth.scopes === null ? "NOT_REQUIRED" : "REQUIRED"),
        getAuthorizationUrl: () => null,
        getAuthorizedScopes: () => auth.scopes ?? vm.runInContext("typeof SHK_BUILD !== 'undefined' && SHK_BUILD.scopes || BASE_SCOPES", ctx),
      }),
      getProjectTriggers: () => [],
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => user }),
      getEffectiveUser: () => ({ getEmail: () => user }),
      getScriptTimeZone: () => "Asia/Seoul",
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "sha256", SHA_1: "sha1", MD5: "md5" },
      Charset: { UTF_8: "utf8", US_ASCII: "ascii" },
      computeDigest: (alg, value, charset) => signed(createHash(alg).update(textBytes(value, charset)).digest()),
      computeHmacSha256Signature: (value, key, charset) => signed(createHmac("sha256", textBytes(key, charset)).update(textBytes(value, charset)).digest()),
      base64Encode: (v) => toBuffer(v).toString("base64"),
      base64EncodeWebSafe: (v) => toBuffer(v).toString("base64").replace(/\+/g, "-").replace(/\//g, "_"),
      base64Decode: (s) => signed(Buffer.from(s, "base64")),
      // Apps Script throws on input that is not base64 (padding included).
      base64DecodeWebSafe: (s) => {
        if (!/^[A-Za-z0-9_-]*={0,2}$/.test(s) || s.length % 4) throw new Error("Could not decode string.");
        return signed(Buffer.from(s, "base64url"));
      },
      newBlob: (v) => ({ getDataAsString: () => toBuffer(v).toString("utf8"), getBytes: () => signed(toBuffer(v)) }),
      getUuid: () => randomUUID(),
      sleep: (ms) => void (clock.now += ms),
    },
  };

  let ctx = null;
  /** A new execution: fresh globals, same spreadsheet, properties and cache. */
  function fresh() {
    ctx = es2019Context(services);
    for (const f of sources) vm.runInContext(f.code, ctx, { filename: f.name });
    if (prelude) vm.runInContext(prelude, ctx);
    return ctx;
  }
  fresh();

  const response = (out) => {
    const body = out.getContent();
    let json;
    if (out.mime === "application/json") json = JSON.parse(body);
    return { mime: out.mime, body, json };
  };

  return {
    get ctx() {
      return ctx;
    },
    ss,
    sheets: ss.sheets,
    stores,
    cache,
    fetched,
    ui,
    locks,
    clock,
    auth,
    tick: (ms) => void (clock.now += ms),
    /** Runs other code from the next execution on, as a deployment moved to another version does; the sheet, properties and cache stay. */
    deploy(files) {
      sources.splice(0, sources.length, ...files.map((f) => ({ name: f.name, code: f.code ?? readFileSync(f.path, "utf8") })));
    },
    /** Calls a global function in a new execution (a menu item, a trigger, setup()). */
    run: (name, ...args) => fresh()[name](...args),
    /** Evaluates an expression in a new execution. */
    evaluate: (expr) => vm.runInContext(expr, fresh()),
    get: (parameter = {}) => response(fresh().doGet({ parameter, parameters: Object.fromEntries(Object.entries(parameter).map(([k, v]) => [k, [v]])), queryString: new URLSearchParams(parameter).toString() })),
    /** A POST with this exact body text (the site and the MCP send JSON as text/plain). */
    postText: (contents, type = "text/plain") => response(fresh().doPost({ parameter: {}, postData: { contents, type, length: contents.length } })),
    post(body) {
      return this.postText(JSON.stringify(body));
    },
  };
}
