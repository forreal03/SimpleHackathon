// google_preflight (SPEC 8.4 step 1, PROV-1, PROV-8, PROV-11): what this PC and Google account allow, which Tier to
// use, and the steps only a person can do, each with how often, why and where. It reads only: clasp is never
// downloaded here (`npx --no`), so the first ~263 MB download happens when backend_plan's create runs.
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { loadV2Event } from "../event/source.js";
import { safeSettings } from "../setup/settings.js";
import { readBinding } from "./binding.js";
import { CLASP_VERSION, ClaspError, excerptOf, runClasp, type ClaspFailure, type ClaspRunner } from "./clasp.js";

/**
 * The kit's Tier 0 template sheet (`/copy` link, SPEC 8.2, 8.4 step 1, Q4): a blank sheet in the kit account whose
 * bound project holds each release's backend code (`npm run rehearsal:google -- --template`). The owner approved
 * its public link and this address in the kit on 2026-12-06; the sheet id is public, so brand scan skips this line.
 */
export const TIER0_TEMPLATE_URL: string | null = "https://docs.google.com/spreadsheets/d/15rrAfX7pSCTQyXbi3reMYoH8_myr60p-XL1CWoVpsZg/copy"; // brand-scan: allow

export const LINKS = {
  api_toggle: "https://script.google.com/home/usersettings",
  oauth_clients: "https://console.cloud.google.com/auth/clients",
  oauth_audience: "https://console.cloud.google.com/auth/audience",
  node: "https://nodejs.org/en/download",
};

/** Tier 0 with the template: the copy brings the kit's code; deploying and approving are the person's (SPEC 8.7, M3 M). */
export const TEMPLATE_PATH = `Open ${TIER0_TEMPLATE_URL} signed in to the Google account that will own the event's sheet and press Make a copy (the kit's Apps Script comes with it). In the copy open Extensions › Apps Script and choose Deploy › New deployment: the kit's manifest already picks Web app, Execute as: Me and Who has access: Anyone, so press Deploy, authorize access and copy the web app URL that ends in /exec.`;

/** Tier 0 without the template: a blank sheet, the kit's backend files pasted into its Apps Script editor. */
export const PASTE_PATH =
  "Make a blank Google Sheet, open Extensions › Apps Script, create the files Core.gs, Rules.gs and Build.gs with the contents of the kit's dist/backend/ files (show appsscript.json via Project Settings and replace it too), then Deploy › New deployment › Web app with Execute as: Me and Who has access: Anyone. Then run the sheet menu SimpleHackathon › 연결 and enter the code with setup_wizard action google.";

const ADMIN_REQUEST = [
  "Google Workspace 관리자님께,",
  "",
  "해커톤 운영에 SimpleHackathon 키트를 쓰려고 합니다. 키트는 Google이 만든 Apps Script 명령줄 도구(clasp)로 시트에 묶인 Apps Script를 만들고 웹 앱으로 배포합니다. 지금 계정에서는 조직 정책 때문에 이 과정이 막힙니다. 아래 가운데 하나를 허용해 주실 수 있을까요?",
  "",
  "1. 관리 콘솔 › 보안 › API 제어 › 앱 액세스 제어에서 Google Apps Script 명령줄 도구(clasp)를 신뢰할 수 있는 앱으로 허용",
  "2. 이 계정의 Apps Script 사용과 \"모든 사용자\" 액세스 웹 앱 배포 허용(참가자가 로그인 없이 신청서를 여는 데 필요합니다)",
  "3. 웹 앱이 외부 주소(oauth2.googleapis.com의 토큰 확인)에 요청하는 것을 허용",
  "",
  "어려우시면 대회 전용 개인 Google 계정을 쓰겠습니다. 감사합니다.",
].join("\n");

const run = (file: string, args: string[]) =>
  new Promise<string | null>((resolve) => {
    execFile(process.platform === "win32" ? `${file}.cmd` : file, args, { timeout: 15_000, shell: process.platform === "win32", windowsHide: true }, (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });

/** clasp's login, without downloading clasp. */
async function claspState(runner: ClaspRunner) {
  try {
    const out = await runner(["show-authorized-user"], { cwd: tmpdir(), download: false, timeoutMs: 30_000 });
    const loggedIn = /logged in as/i.test(out) && !/not logged in/i.test(out);
    return { downloaded: true, logged_in: loggedIn, problem: loggedIn ? null : ("not_logged_in" as ClaspFailure), excerpt: null };
  } catch (e) {
    const kind: ClaspFailure = e instanceof ClaspError ? e.kind : "unknown";
    const excerpt = e instanceof ClaspError ? e.excerpt : excerptOf(String(e));
    const ran = kind === "not_logged_in" || kind === "api_disabled" || kind === "policy";
    return { downloaded: kind === "not_downloaded" || kind === "no_npx" ? false : ran ? true : null, logged_in: kind === "not_logged_in" ? false : null, problem: kind, excerpt };
  }
}

export async function googlePreflight(event: string | undefined, deps: { clasp?: ClaspRunner; npx?: () => Promise<string | null> } = {}) {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  const nodeOk = major > 22 || (major === 22 && minor >= 13);
  const npx = await (deps.npx ?? (() => run("npx", ["--version"])))();
  const clasp = npx ? await claspState(deps.clasp ?? runClasp) : { downloaded: false, logged_in: null, problem: "no_npx" as ClaspFailure, excerpt: null };
  const policy = clasp.problem === "policy";
  const apiOff = clasp.problem === "api_disabled";

  const binding = event ? readBinding(event) : null;
  let clientId = !!safeSettings().google?.client_id;
  if (event) {
    try {
      clientId ||= !!(loadV2Event(event).config as { site?: { google_client_id?: string | null } } | null)?.site?.google_client_id;
    } catch {
      // a broken event.yaml shows in event_get
    }
  }

  const tier: 0 | 1 = !npx || !nodeOk || policy ? 0 : 1;
  const steps = [
    {
      step: "Create the participant sign-in OAuth client (Web application) in Google Cloud console, set its audience to In production and add the site address as an authorized JavaScript origin; paste the client id in setup_wizard action google.",
      frequency: "once per organization",
      why: "Console work; every Tier needs it. In Testing only listed test users can sign in (U25).",
      links: [LINKS.oauth_clients, LINKS.oauth_audience],
      done: clientId,
    },
    ...(tier === 1
      ? [
          {
            step: "Turn on Google Apps Script API in the Apps Script user settings.",
            frequency: "once per Google account",
            why: "Nothing can turn it on for you, not even an admin or an API.",
            links: [LINKS.api_toggle],
            done: apiOff ? false : null,
          },
          {
            step: `Run \`npx -y @google/clasp@${CLASP_VERSION} login\` in a terminal and allow access in the browser (use one Google account per browser window, U6).`,
            frequency: "once per PC",
            why: "A user consent; service accounts cannot use the Apps Script API.",
            links: [],
            done: clasp.logged_in,
          },
        ]
      : [
          {
            step: TIER0_TEMPLATE_URL ? TEMPLATE_PATH : `The kit's template sheet is not published yet. ${PASTE_PATH}`,
            frequency: "once per backend",
            why: "A copy does not bring the deployment or the approval with it.",
            links: TIER0_TEMPLATE_URL ? [TIER0_TEMPLATE_URL] : [],
            done: binding?.web_app_url ? true : null,
          },
        ]),
    {
      step: "In the event's sheet run the menu SimpleHackathon › 연결, review and allow access, then type the 10-minute connection code into setup_wizard action google.",
      frequency: "once per backend, again when its scopes grow",
      why: "Nothing can approve the deployer's own scopes for them.",
      links: [],
      done: binding ? !!binding.operators && Object.keys(binding.operators).length > 0 : null,
    },
  ];

  const notes: string[] = [];
  if (!nodeOk) notes.push(`Node ${process.versions.node} is older than 22.13; install Node 22.13 or later (${LINKS.node}) to use Tier 1.`);
  if (!npx) notes.push(`npx was not found, so clasp cannot run here (Tier 1). Install Node 22.13 or later with npm (${LINKS.node}), or use Tier 0.`);
  if (clasp.problem === "not_downloaded") notes.push(`clasp ${CLASP_VERSION} is not downloaded yet; backend_plan create downloads it the first time (about 263 MB).`);
  if (apiOff) notes.push("The Apps Script API is off for this Google account.");
  if (policy) notes.push("Your organization's Workspace policy blocks clasp. Send admin_request to your Workspace admin, or use a personal Google account just for the event (SPEC 8.6).");
  if (clasp.problem === "unknown" || clasp.problem === "timeout") notes.push(`Could not tell what clasp said; it is shown as excerpt.`);
  if (tier === 0 && !TIER0_TEMPLATE_URL) notes.push("The kit's Tier 0 template sheet is not published yet; the steps give the paste-in path.");

  return {
    recommended_tier: tier,
    ready: tier === 1 && clasp.logged_in === true && !apiOff,
    checks: {
      node: { version: process.versions.node, ok: nodeOk },
      npx: npx ? "found" : "missing",
      clasp: { version: CLASP_VERSION, downloaded: clasp.downloaded, logged_in: clasp.logged_in, problem: clasp.problem, ...(clasp.excerpt ? { excerpt: clasp.excerpt } : {}) },
      apps_script_api: apiOff ? "off" : clasp.logged_in ? "unknown until the first backend_plan create" : "unknown",
      workspace_policy: policy ? "blocked" : "not seen",
    },
    template: { tier0_url: TIER0_TEMPLATE_URL, published: !!TIER0_TEMPLATE_URL },
    human_steps: steps,
    ...(policy ? { admin_request: ADMIN_REQUEST } : {}),
    notes,
    next:
      tier === 1
        ? "Do the steps whose done is not true, then make the backend with backend_plan (action create) and plan_apply."
        : "Do the Tier 0 steps above; the connection code step binds the backend to the event.",
  };
}
