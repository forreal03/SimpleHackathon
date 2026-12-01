// appsscript.json for the generic backend (PROV-3, ADD-5): a web app run as the deployer and open to anyone
// (the participant site and the MCP call it without a Google session), the V8 runtime, the least scopes the core
// needs, and an add-on's scopes only when an event turns that add-on on.

/** Read and write the bound sheet, call tokeninfo, show the sheet menu and dialogs. Core.gs BASE_SCOPES is the same list. */
export const BASE_SCOPES = [
  "https://www.googleapis.com/auth/spreadsheets.currentonly",
  "https://www.googleapis.com/auth/script.external_request",
  "https://www.googleapis.com/auth/script.container.ui",
];

/** Scopes an add-on adds (SPEC ADD-5). An add-on without an entry needs no new scope. */
export const ADDON_SCOPES = {
  upload: ["https://www.googleapis.com/auth/drive.file"],
  mail: ["https://www.googleapis.com/auth/script.send_mail"],
};

/** The manifest for the add-ons that are on (ids), in a stable order so the same input gives the same file. */
export function manifest({ addons = [], timeZone = "Asia/Seoul" } = {}) {
  const extra = addons.flatMap((id) => (Object.hasOwn(ADDON_SCOPES, id) ? ADDON_SCOPES[id] : []));
  return {
    timeZone,
    dependencies: {},
    exceptionLogging: "STACKDRIVER",
    runtimeVersion: "V8",
    webapp: { executeAs: "USER_DEPLOYING", access: "ANYONE_ANONYMOUS" },
    oauthScopes: [...BASE_SCOPES, ...[...new Set(extra)].sort()],
  };
}
