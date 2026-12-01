// Runs Config.gs + Code.gs on the backend package's Apps Script harness (packages/backend/test/harness), which
// gives every request a fresh ES2019 execution with fakes of the Apps Script services.
// It also builds fake Google ID tokens for the sign-in tests; they carry a dummy signature and are not real credentials.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fakeGoogle, idToken } from "../../backend/test/fake-google.mjs";
import { createGas } from "../../backend/test/harness/index.mjs";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "apps-script");

/**
 * tokens: what the fake Google tokeninfo answers, by token string. A claims object is a valid token,
 * a number is that HTTP status (Google down, for example); a token not listed gets 400 like a forged one.
 */
export function loadBackend({ props = { CLIENT_ID: "cid" }, tokens = {}, gate } = {}) {
  let gas;
  const google = fakeGoogle({ tokens, now: () => gas.clock.now });
  gas = createGas({
    files: ["Config.gs", "Code.gs"].map((name) => ({ name, path: path.join(dir, name) })),
    fetch: (url) => google.fetch(url),
    prelude: gate ? `GATE = ${JSON.stringify(gate)};` : "",
    props,
  });
  return {
    get ctx() {
      return gas.ctx;
    },
    sheets: gas.sheets,
    cache: gas.cache,
    fetched: gas.fetched,
    tick: gas.tick,
    get: (params) => gas.get(params).json,
    post: (body) => gas.post(body).json,
  };
}

// Fake Google ID tokens for testing the backend's sign-in check. They are built at runtime from test claims,
// carry a dummy signature and are not real credentials; do not replace them with real tokens.

/** What Google's tokeninfo answers for a valid ID token (strings, as tokeninfo sends them). */
export const token = (email, sub, extra = {}) => ({
  aud: "cid", iss: "https://accounts.google.com", email, email_verified: "true", sub, exp: String(Math.floor(Date.now() / 1000) + 3600), ...extra,
});

/** An ID token string (header.payload.signature) carrying these claims, as the page would send it. */
export const jwt = idToken;

/** loadBackend's tokens for these claims: each valid token string mapped to what Google answers. */
export const known = (...claims) => Object.fromEntries(claims.map((c) => [jwt(c), c]));
