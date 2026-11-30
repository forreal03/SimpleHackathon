// Runs Config.gs + Code.gs in a sandbox with small fakes of the Apps Script services.
// It also builds fake Google ID tokens for the sign-in tests; they carry a dummy signature and are not real credentials.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "apps-script");

class FakeSheet {
  constructor(name) { this.name = name; this.cells = []; this.formats = []; }
  getName() { return this.name; }
  getLastRow() { return this.cells.length; }
  getLastColumn() { return this.cells.reduce((m, r) => Math.max(m, r.length), 0); }
  setFrozenRows() {}
  getRange(row, col, rows = 1, cols = 1) {
    const sheet = this;
    return {
      getValues() {
        return Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => sheet.cells[row - 1 + i]?.[col - 1 + j] ?? ""));
      },
      setValues(values) {
        values.forEach((r, i) => r.forEach((v, j) => {
          const line = (sheet.cells[row - 1 + i] ??= []);
          line[col - 1 + j] = v;
        }));
      },
      setNumberFormats(f) { sheet.formats[row - 1] = f[0]; },
    };
  }
}

/**
 * tokens: what the fake Google tokeninfo answers, by token string. A claims object is a valid token,
 * a number is that HTTP status (Google down, for example); a token not listed gets 400 like a forged one.
 */
export function loadBackend({ props = { CLIENT_ID: "cid" }, tokens = {}, gate } = {}) {
  const sheets = new Map();
  const cache = new Map();
  const fetched = [];
  // The script's clock. Starts now; tick() moves it forward.
  const clock = { now: Date.now() };
  class FakeDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(clock.now); }
    static now() { return clock.now; }
  }
  const ss = {
    getSheetByName: (n) => sheets.get(n) ?? null,
    insertSheet: (n) => { const s = new FakeSheet(n); sheets.set(n, s); return s; },
  };
  const ctx = {
    console,
    Date: FakeDate, JSON, Math, String, Number, Array, Object, RegExp, Error, isNaN, encodeURIComponent,
    Logger: { log: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ ...props }) }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss, flush: () => {} },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: "sha256" },
      computeDigest: (_a, s) => [...createHash("sha256").update(s).digest()],
      base64Encode: (bytes) => Buffer.from(bytes).toString("base64"),
      // Apps Script returns signed bytes and throws on input that is not base64.
      base64DecodeWebSafe: (s) => {
        if (!/^[A-Za-z0-9_-]*={0,2}$/.test(s) || s.length % 4) throw new Error("Could not decode string.");
        return [...Buffer.from(s, "base64url")].map((b) => (b > 127 ? b - 256 : b));
      },
      newBlob: (bytes) => ({ getDataAsString: () => Buffer.from(bytes.map((b) => b & 255)).toString("utf8") }),
    },
    UrlFetchApp: {
      fetch(url) {
        fetched.push(url);
        const token = decodeURIComponent(url.split("id_token=")[1]);
        const info = tokens[token];
        const status = typeof info === "number" ? info : info ? 200 : 400;
        const text = status === 200 ? JSON.stringify(info) : JSON.stringify({ error: "invalid_token" });
        return { getResponseCode: () => status, getContentText: () => text };
      },
    },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (s) => ({ body: s, setMimeType() { return this; } }) },
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(path.join(dir, "Config.gs"), "utf8"), ctx, { filename: "Config.gs" });
  vm.runInContext(readFileSync(path.join(dir, "Code.gs"), "utf8"), ctx, { filename: "Code.gs" });
  if (gate) vm.runInContext(`GATE = ${JSON.stringify(gate)};`, ctx);

  const call = (fn, arg) => {
    vm.runInContext("MEMO = { props: null, ss: null, data: null, busy: false };", ctx); // fresh per request, like Apps Script
    return JSON.parse(ctx[fn](arg).body);
  };
  return {
    ctx,
    sheets,
    cache,
    fetched,
    tick: (ms) => { clock.now += ms; },
    get: (params) => call("doGet", { parameter: params }),
    post: (body) => call("doPost", { postData: { contents: JSON.stringify(body) } }),
  };
}

// Fake Google ID tokens for testing the backend's sign-in check. They are built at runtime from test claims,
// carry a dummy signature and are not real credentials; do not replace them with real tokens.

/** What Google's tokeninfo answers for a valid ID token (strings, as tokeninfo sends them). */
export const token = (email, sub, extra = {}) => ({
  aud: "cid", iss: "https://accounts.google.com", email, email_verified: "true", sub, exp: String(Math.floor(Date.now() / 1000) + 3600), ...extra,
});

/** An ID token string (header.payload.signature) carrying these claims, as the page would send it. */
export function jwt(claims) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const payload = { ...claims, email_verified: claims.email_verified === "true" || claims.email_verified === true, exp: Number(claims.exp) };
  return `${part({ alg: "RS256", kid: "test", typ: "JWT" })}.${part(payload)}.${Buffer.from(`sig:${claims.sub}`).toString("base64url")}`;
}

/** loadBackend's tokens for these claims: each valid token string mapped to what Google answers. */
export const known = (...claims) => Object.fromEntries(claims.map((c) => [jwt(c), c]));
