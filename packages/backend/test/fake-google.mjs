// A fake of the Google identity endpoints the backend calls (tokeninfo), and test ID tokens.
// The tokens are built at runtime from test claims and carry a dummy signature; they are not credentials and no
// real Google service accepts them. Do not replace them with real tokens.

export const TEST_CLIENT_ID = "test-client-0001.apps.googleusercontent.com";

/** Claims as tokeninfo answers them for a valid ID token (every value a string, as tokeninfo sends them). */
export function claims(email, sub, extra = {}, now = Date.now()) {
  return { aud: TEST_CLIENT_ID, iss: "https://accounts.google.com", email, email_verified: "true", sub, exp: String(Math.floor(now / 1000) + 3600), ...extra };
}

/** An ID token string (header.payload.signature) carrying these claims, as the site sends it. */
export function idToken(c) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const payload = { ...c, email_verified: c.email_verified === "true" || c.email_verified === true, exp: Number(c.exp) };
  return `${part({ alg: "RS256", kid: "test", typ: "JWT" })}.${part(payload)}.${Buffer.from(`sig:${c.sub}`).toString("base64url")}`;
}

/**
 * The UrlFetchApp side of Google: tokeninfo answers the claims of a known token, 400 for an unknown (forged) or
 * expired one, and a number in the table is returned as that HTTP status (Google down). `now` is the script clock.
 */
export function fakeGoogle({ tokens = {}, now = () => Date.now() } = {}) {
  const table = new Map(Object.entries(tokens));
  const json = (status, body) => ({ status, body: JSON.stringify(body), headers: { "Content-Type": "application/json; charset=UTF-8" } });
  return {
    /** Registers claims and returns the token string. */
    sign(c) {
      const t = idToken(c);
      table.set(t, c);
      return t;
    },
    set: (token, answer) => void table.set(token, answer),
    fetch(url) {
      const u = new URL(url);
      if (u.host !== "oauth2.googleapis.com" || u.pathname !== "/tokeninfo") return json(404, { error: "not_found" });
      const answer = table.get(u.searchParams.get("id_token") ?? "");
      if (typeof answer === "number") return json(answer, { error: "backend_error" });
      if (!answer || Number(answer.exp) * 1000 <= now()) return json(400, { error: "invalid_token", error_description: "Invalid Value" });
      return json(200, answer);
    },
  };
}
