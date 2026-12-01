import { readFileSync, existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LoadedEvent } from "../config/load.js";
import { parseCsv } from "./csv.js";
import { signJwt, untrusted, UserError } from "../lib/util.js";
import { sheetTables } from "../google/roster.js";

export interface Table {
  name: string;
  headers: string[];
  rows: Record<string, string>[];
}

export type TableReader = (name: string) => Promise<Table>;

/** The tab (or CSV file) does not exist. Optional tabs are skipped; required ones become a roster problem. */
export class TabMissingError extends UserError {
  constructor(readonly tab: string, detail: string) {
    super(detail);
    this.name = "TabMissingError";
  }
}

function toTable(name: string, values: string[][]): Table {
  const [head = [], ...body] = values;
  const headers = head.map((h) => String(h ?? "").trim());
  const rows = body.map((cells) => {
    const rec: Record<string, string> = {};
    headers.forEach((h, i) => {
      if (h) rec[h] = String(cells[i] ?? "").trim();
    });
    return rec;
  });
  return { name, headers, rows };
}

const SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const TOKEN_URI = "https://oauth2.googleapis.com/token";
const NO_CREDENTIALS =
  "No Google credentials. Set GOOGLE_APPLICATION_CREDENTIALS to a service account key, or run " +
  "`gcloud auth application-default login --scopes=https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/spreadsheets.readonly`.";

/** HTTP failure from a Google API, with Google's own message. */
class GoogleHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

interface Credentials {
  type?: string;
  client_email?: string;
  private_key?: string;
  token_uri?: string;
  client_id?: string;
  client_secret?: string;
  refresh_token?: string;
}

/** Service account (GOOGLE_SERVICE_ACCOUNT_JSON / GOOGLE_APPLICATION_CREDENTIALS) or the operator's gcloud login (ADC file). */
function credentials(): Credentials | null {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const adc = process.platform === "win32"
    ? path.join(process.env.APPDATA ?? "", "gcloud", "application_default_credentials.json")
    : path.join(os.homedir(), ".config", "gcloud", "application_default_credentials.json");
  const file = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? (existsSync(adc) ? adc : null);
  return file ? JSON.parse(readFileSync(file, "utf8")) : null;
}

let cached: { token: string; until: number } | null = null;

/** An access token for read-only Sheets, exchanged with plain fetch (no Google client library, SPEC 13.3 D2). */
async function accessToken(): Promise<string> {
  if (cached && Date.now() < cached.until) return cached.token;
  const c = credentials();
  let body: URLSearchParams;
  if (c?.type === "service_account" && c.client_email && c.private_key) {
    const iat = Math.floor(Date.now() / 1000);
    const aud = c.token_uri ?? TOKEN_URI;
    body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signJwt({ iss: c.client_email, scope: SCOPE, aud, iat, exp: iat + 3600 }, c.private_key) });
  } else if (c?.type === "authorized_user" && c.refresh_token) {
    body = new URLSearchParams({ grant_type: "refresh_token", client_id: c.client_id ?? "", client_secret: c.client_secret ?? "", refresh_token: c.refresh_token });
  } else throw new UserError(NO_CREDENTIALS);
  const res = await fetch(c.token_uri ?? TOKEN_URI, { method: "POST", body, signal: AbortSignal.timeout(30_000) });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!res.ok || !data.access_token) throw new UserError(`Google did not issue a token (HTTP ${res.status}: ${data.error_description ?? data.error ?? "no detail"}). ${NO_CREDENTIALS}`);
  cached = { token: data.access_token, until: Date.now() + ((data.expires_in ?? 3600) - 60) * 1000 };
  return cached.token;
}

/** The email the spreadsheet must be shared with, when a service account is used. */
export function serviceAccountEmail(): string | null {
  try {
    const c = credentials();
    return c?.type === "service_account" ? c.client_email ?? null : null;
  } catch {
    return null;
  }
}

function sheetsError(err: unknown, what: string, tab?: string): Error {
  if (!(err instanceof GoogleHttpError)) return err instanceof Error ? err : new Error(String(err));
  const { status, message } = err;
  if (status === 400 && tab && /Unable to parse range/i.test(message)) {
    return new TabMissingError(tab, `The spreadsheet has no tab named "${tab}".`);
  }
  if (status === 403 || status === 404) {
    const sa = serviceAccountEmail();
    return new UserError(
      `Cannot read ${what} (HTTP ${status}). ` +
        (sa ? `Share the spreadsheet with ${sa} as Viewer.` : "Check that your Google login can open the spreadsheet.") +
        " Also check that the Google Sheets API is enabled for the credentials' project.",
    );
  }
  return err;
}

async function sheetsGet<T>(url: string, what: string, tab?: string): Promise<T> {
  try {
    const res = await fetch(url, { headers: { authorization: `Bearer ${await accessToken()}` }, signal: AbortSignal.timeout(30_000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new GoogleHttpError(res.status, (data as { error?: { message?: string } }).error?.message ?? res.statusText);
    return data as T;
  } catch (err) {
    throw sheetsError(err, what, tab);
  }
}

const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const rangeOf = (tab: string, cells = "") => encodeURIComponent(`'${tab.replace(/'/g, "''")}'${cells}`);

/** Read-only access to the event's roster tables. Never writes to the sheet. */
export function tableReader(ev: LoadedEvent): TableReader {
  const roster = ev.cfg.roster;
  if (roster.source === "backend") return sheetTables(ev.id);

  if (roster.source !== "google_sheets") {
    return async (name) => {
      const file = path.resolve(ev.dir, name);
      if (!file.startsWith(ev.dir + path.sep)) throw new UserError(`CSV path must stay inside the event folder: ${name}`);
      if (!existsSync(file)) throw new TabMissingError(name, `CSV not found: ${file}`);
      return toTable(name, parseCsv(readFileSync(file, "utf8")));
    };
  }

  const id = roster.spreadsheet_id!;
  return async (tab) => {
    const data = await sheetsGet<{ values?: string[][] }>(`${SHEETS}/${encodeURIComponent(id)}/values/${rangeOf(tab)}?majorDimension=ROWS`, `tab "${tab}"`, tab);
    return toTable(tab, data.values ?? []);
  };
}

export interface TabReport {
  role: string;
  tab: string;
  exists: boolean;
  rows?: number;
  headers?: string[];
  missing_columns?: string[];
}

/** What is in the designated spreadsheet (or CSV folder) and how it matches event.yaml. */
export async function describeSources(ev: LoadedEvent, wanted: { role: string; tab: string; columns: string[] }[]) {
  const roster = ev.cfg.roster;
  let title: string | null = null;
  let tabs: string[];

  if (roster.source === "backend") {
    tabs = ["participants", "teams", "staff"];
  } else if (roster.source !== "google_sheets") {
    tabs = existsSync(ev.dir) ? readdirSync(ev.dir).filter((f) => f.toLowerCase().endsWith(".csv")) : [];
  } else {
    const meta = await sheetsGet<{ properties?: { title?: string }; sheets?: { properties?: { title?: string } }[] }>(
      `${SHEETS}/${encodeURIComponent(roster.spreadsheet_id!)}?fields=properties.title,sheets.properties.title`,
      "the spreadsheet",
    );
    title = meta.properties?.title ? untrusted(meta.properties.title, 120) : null;
    tabs = (meta.sheets ?? []).map((s) => s.properties?.title ?? "").filter(Boolean);
  }

  const read = tableReader(ev);
  const reports: TabReport[] = [];
  for (const w of wanted) {
    if (!tabs.includes(w.tab)) {
      reports.push({ role: w.role, tab: w.tab, exists: false });
      continue;
    }
    const t = await read(w.tab);
    reports.push({
      role: w.role,
      tab: w.tab,
      exists: true,
      rows: t.rows.length,
      headers: t.headers.filter(Boolean),
      missing_columns: w.columns.filter((c) => !t.headers.includes(c)),
    });
  }
  // Tab and column names are compared raw above and shown cleaned up: a form's columns are its question titles.
  return {
    source: roster.source,
    spreadsheet_title: title,
    all_tabs: tabs.map((t) => untrusted(t, 80)),
    configured: reports.map((r) => (r.headers ? { ...r, headers: r.headers.map((h) => untrusted(h, 80)) } : r)),
    share_with: serviceAccountEmail(),
  };
}

/** Throws a helpful error when a configured column is not in the table. */
export function requireColumns(table: Table, columns: (string | undefined)[]): void {
  const missing = columns.filter((c): c is string => !!c && !table.headers.includes(c));
  if (missing.length) {
    throw new UserError(
      `Tab "${table.name}" has no column ${missing.map((m) => `"${m}"`).join(", ")}. ` +
        `Columns found: ${table.headers.filter(Boolean).map((h) => `"${untrusted(h, 80)}"`).join(", ")}. Fix the column mapping in event.yaml.`,
    );
  }
}
