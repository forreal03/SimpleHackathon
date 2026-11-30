// The roster's Google Sheets read without a Google client library (SPEC 13.3 D2): service-account token exchange,
// read-only scope, and the sharing hint on 403.
import { generateKeyPairSync, createVerify } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tableReader } from "../src/roster/sources.js";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const sa = { type: "service_account", client_email: "reader@example-project.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
const ev = { dir: "/nowhere", cfg: { roster: { source: "google_sheets", spreadsheet_id: "sheet-1" } } } as never;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Google Sheets roster read", () => {
  it("trades a signed service-account JWT for a read-only token, then reads the tab with it", async () => {
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_JSON", JSON.stringify(sa));
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "ya29.test", expires_in: 3600 });
      if (String(url).includes("/sheet-1/values/")) return Response.json({ values: [["이름", "팀"], ["가", "01"]] });
      return Response.json({ error: { message: "The caller does not have permission" } }, { status: 403 });
    });
    const table = await tableReader(ev)("참가자");
    expect(table.rows).toEqual([{ 이름: "가", 팀: "01" }]);

    const form = new URLSearchParams(String(calls[0]!.init!.body));
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [h, p, sig] = form.get("assertion")!.split(".");
    const claims = JSON.parse(Buffer.from(p!, "base64url").toString());
    expect(claims).toMatchObject({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/spreadsheets.readonly", aud: "https://oauth2.googleapis.com/token" });
    expect(createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey, sig!, "base64url")).toBe(true);
    expect(new Headers(calls[1]!.init!.headers).get("authorization")).toBe("Bearer ya29.test");
    expect(calls[1]!.url).toContain("/spreadsheets/sheet-1/values/");

    // The token is reused; a 403 names the account to share the sheet with.
    await expect(tableReader({ ...(ev as object), cfg: { roster: { source: "google_sheets", spreadsheet_id: "other" } } } as never)("x")).rejects.toThrow(
      /Share the spreadsheet with reader@example-project/,
    );
    expect(calls.filter((c) => c.url.includes("oauth2"))).toHaveLength(1);
  });
});
