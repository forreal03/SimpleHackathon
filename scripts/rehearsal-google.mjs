#!/usr/bin/env node
// `npm run rehearsal:google`: the M3 completion check, "a real Google account rehearsal up to an application, end to
// end" (SPEC 17, M3 step M), driven through the built MCP bundle with a real MCP client over stdio, the way an
// operator's client runs it. It uses the kit test account (SPEC 19.2) on this PC only and never runs in CI.
//
//   npm run rehearsal:google                              the standing rehearsal backend and site, start to end
//   npm run rehearsal:google -- --create                  a new backend with backend_plan create, up to the check
//                                                         that sees it is not approved yet (HTTP 403, SPEC 8.4 #5)
//   npm run rehearsal:google -- --connect <folder> <code> after approving that backend in its sheet menu 연결:
//                                                         the connection code on setup_wizard's page, then doctor
//   npm run rehearsal:google -- --template                the Tier 0 template sheet: made once, then this build's
//                                                         backend code pushed into it and read back (each release)
//   npm run rehearsal:google -- --tier0 <address> <code>  after copying the template, deploying the copy from its
//                                                         editor and running its menu 연결: a new event connects
//
// The template's ids go into kit-google.json as tier0.script_id and tier0.sheet_id. Making its /copy link public is
// the owner's step and this script never changes sharing.
//
// What it reads, none of which goes into the repository (CONTRIBUTING "키트 시험 계정"):
//   ~/.simplehackathon-kit/kit-google.json   the rehearsal backend's address and ids, the sign-in client id
//   keychain service simplehackathon-kit-test  operator-id, operator-key (the standing backend's operator),
//                                            participant-client-secret, participant-refresh-token (the test participant)
//   clasp's login (~/.clasprc.json) and the GitHub CLI's login (token mode, HACKATHON_OPS_GITHUB_FROM_GH=1)
// The work folder is ~/.simplehackathon-kit/rehearsal/home. Each run appends one line to
// ~/.simplehackathon-kit/logs/rehearsal-google.jsonl with addresses, ids and the email replaced by placeholders.

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(root, 'packages/mcp/dist');
const KIT_VERSION = JSON.parse(readFileSync(path.join(root, 'packages/mcp/package.json'), 'utf8')).version;
const KIT = process.env.SHK_KIT_HOME || path.join(homedir(), '.simplehackathon-kit');
const KEYCHAIN = 'simplehackathon-kit-test';
/** The public rehearsal site (SPEC 17, M3 step M): fake example data only. */
const SITE_REPO = process.env.SHK_REHEARSAL_REPO ?? 'forreal03/SimpleHackathon-rehearsal';
const EVENT = 'rehearsal';
const OPERATOR = 'rehearsal';
const HOUR = 3_600_000;

if (process.env.CI) fail('rehearsal:google uses the kit test account on this PC and does not run in CI (SPEC 19.2).');
if (!existsSync(path.join(DIST, 'index.js'))) fail('packages/mcp/dist/index.js is missing: npm run build first (npm run rehearsal:google does).');
const conf = JSON.parse(readFileSync(path.join(KIT, 'kit-google.json'), 'utf8'));
const keychain = (account) => execFileSync('security', ['find-generic-password', '-s', KEYCHAIN, '-a', account, '-w'], { encoding: 'utf8' }).trim();

// ---------------------------------------------------------------- record

const steps = [];
const secrets = new Map();
const hide = (value, label) => value && secrets.set(String(value), label);
hide(conf.account, '<account>');
hide(conf.backend?.web_app_url, '<web app>');
hide(conf.backend?.deployment_id, '<deployment>');
hide(conf.backend?.script_id, '<script>');
hide(conf.backend?.sheet_id, '<sheet>');
hide(conf.participant_login?.client_id, '<client id>');
hide(conf.participant_login?.project, '<project>');
/** The text with every known address, id and email replaced by a placeholder. */
function redact(text) {
  let out = String(text);
  for (const [value, label] of [...secrets].sort((a, b) => b[0].length - a[0].length)) out = out.split(value).join(label);
  return out
    .replace(/[A-Za-z0-9._%+*-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, (m) => (/@(?:[\w-]+\.)*example\.com$/.test(m) ? m : '<email>'))
    .replace(/https:\/\/script\.google(?:usercontent)?\.com\/\S+/g, '<web app>')
    .replace(/\bAKfyc[\w-]+/g, '<deployment>')
    .replace(/\b[\w-]{40,}\b/g, '<id>');
}
async function step(name, fn) {
  const started = Date.now();
  process.stdout.write(`▶ ${name} … `);
  try {
    const detail = await fn();
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    steps.push({ name, ok: true, seconds, detail: redact(typeof detail === 'string' ? detail : JSON.stringify(detail ?? '')) });
    console.log(`ok (${seconds}s) ${steps.at(-1).detail.slice(0, 300)}`);
    return detail;
  } catch (err) {
    steps.push({ name, ok: false, seconds: Math.round((Date.now() - started) / 100) / 10, detail: redact(err.message) });
    console.log(`FAILED\n  ${redact(err.message)}`);
    throw err;
  }
}
function save(mode, extra = {}) {
  const line = { at: new Date().toISOString(), mode, kit: KIT_VERSION, commit: git('rev-parse', '--short', 'HEAD'), ok: steps.every((s) => s.ok), steps, ...extra };
  mkdirSync(path.join(KIT, 'logs'), { recursive: true });
  appendFileSync(path.join(KIT, 'logs', 'rehearsal-google.jsonl'), `${JSON.stringify(line)}\n`);
  console.log(`\n${line.ok ? '리허설 통과' : '리허설 실패'}: ${steps.filter((s) => s.ok).length}/${steps.length}단계. 기록: ${path.join(KIT, 'logs', 'rehearsal-google.jsonl')}`);
  return line;
}
function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}
function fail(message) {
  console.error(message);
  process.exit(2);
}
const must = (ok, message) => {
  if (!ok) throw new Error(message);
};

// ---------------------------------------------------------------- the MCP server, as an operator's client runs it

/** The bundle over stdio, approving every plan in its own prompt (the person running the rehearsal is the operator). */
async function startServer(home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GITHUB_|GOOGLE_APPLICATION|HACKATHON_OPS_|NODE_OPTIONS$)/.test(k)));
  Object.assign(env, { HACKATHON_OPS_HOME: home, HACKATHON_OPS_OPERATOR: OPERATOR, HACKATHON_OPS_GITHUB_FROM_GH: '1' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(DIST, 'index.js')], env, cwd: home, stderr: 'pipe' });
  const client = new Client({ name: 'rehearsal-google', version: KIT_VERSION }, { capabilities: { elicitation: { form: {} } } });
  const prompts = [];
  client.setRequestHandler('elicitation/create', async (req) => {
    prompts.push(req.params.message);
    return { action: 'accept', content: { approve: true } };
  });
  await client.connect(transport);
  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args }, { timeout: 300_000 });
    const text = res.content?.[0]?.text ?? '';
    if (res.isError) throw new Error(`${name}: ${text}`);
    return JSON.parse(text);
  };
  return { call, prompts, close: () => client.close() };
}

/** A plan and its apply; null when the plan has nothing to do. */
async function planAndApply(server, tool, args) {
  const plan = await server.call(tool, args);
  if (!plan.plan_id) return { plan, applied: null };
  const applied = await server.call('plan_apply', { event: args.event, plan_id: plan.plan_id });
  must(applied.status === 'done', `${tool} apply: ${applied.status} ${JSON.stringify(applied.failed ?? applied)}`);
  return { plan, applied };
}
const notes = (applied) => applied?.applied?.map((a) => `${a.op}: ${a.note ?? 'done'}`).join(' | ') ?? 'nothing to apply';

// ---------------------------------------------------------------- the event

const iso = (ms) => `${new Date(Math.floor(ms / 60_000) * 60_000 + 9 * HOUR).toISOString().slice(0, 19)}+09:00`;

/** setup_wizard init (the kit's own path), then the rehearsal's dates around now, so recruiting is open. */
async function writeEvent(server, home, event, org) {
  const file = path.join(home, 'events', event, 'event.yaml');
  if (!existsSync(file)) await server.call('setup_wizard', { action: 'init', event_id: event, org });
  const doc = YAML.parseDocument(readFileSync(file, 'utf8'));
  const now = Date.now();
  const end = now + 8 * 24 * HOUR;
  doc.setIn(['event', 'name'], 'SimpleHackathon 리허설');
  doc.setIn(['schedule', 'recruit'], doc.createNode({ open: iso(now - HOUR), close: iso(now + 3 * 24 * HOUR) }));
  doc.setIn(['schedule', 'main'], doc.createNode({ start: iso(end - 24 * HOUR), end: iso(end), submit_deadline: iso(end - 5 * HOUR) }));
  doc.setIn(['tracks', 'assignment', 'submit_deadline'], iso(end - 6 * HOUR));
  doc.setIn(['reviewers', 'expires_at'], iso(end + 30 * 24 * HOUR));
  // A bound event reads its roster from the sheet (SPEC 17, M3 step K); the 0.3.0 roster field is not needed.
  doc.deleteIn(['roster']);
  writeFileSync(file, doc.toString());
  const { check } = await server.call('event_get', { event });
  must(check.errors === 0, `event_get: ${JSON.stringify(check.diagnostics).slice(0, 500)}`);
  return file;
}

/** The sign-in client id through setup_wizard action google's page (SPEC 9.4): config.json and site.google_client_id. */
async function putClientId(server, event, clientId) {
  const page = await server.call('setup_wizard', { action: 'google', event });
  const html = await fetch(page.url).then((r) => r.text());
  const state = html.match(/name="state" value="([\w-]+)"/)?.[1];
  const res = await fetch(`${page.url}client`, { method: 'POST', body: new URLSearchParams({ state, client_id: clientId }) });
  must(res.status === 200, `setup_wizard google client: HTTP ${res.status}`);
  return page;
}

// ---------------------------------------------------------------- the standing backend

const account = (home, name) => `${name}-${createHash('sha256').update(path.resolve(home)).digest('hex').slice(0, 12)}`;
/**
 * The standing backend was made and connected in step B (its sheet menu 연결, SPEC 8.7): seed this work folder's
 * binding from kit-google.json and the operator key into the kit's keychain entry, as setup_wizard would have.
 */
function seedBinding(home) {
  const dir = path.join(home, 'events', EVENT);
  const file = path.join(dir, 'binding.json');
  const operatorId = keychain('operator-id');
  hide(operatorId, '<operator>');
  const name = `BACKEND_OPERATOR_KEY.${EVENT}.${operatorId}`;
  try {
    execFileSync('security', ['find-generic-password', '-s', 'simplehackathon', '-a', account(home, name)], { stdio: 'ignore' });
  } catch {
    const key = Buffer.from(keychain('operator-key')).toString('base64');
    execFileSync('security', ['-i'], { input: `add-generic-password -U -s simplehackathon -a ${account(home, name)} -w ${key}\n`, stdio: ['pipe', 'ignore', 'ignore'] });
  }
  if (existsSync(file)) return 'binding kept';
  const b = conf.backend;
  const [owner, repo] = SITE_REPO.split('/');
  writeFileSync(file, `${JSON.stringify({
    provisioning_mode: 'tier1', web_app_url: b.web_app_url, script_id: b.script_id, sheet_id: b.sheet_id, deployment_id: b.deployment_id,
    operators: { [OPERATOR]: operatorId }, connected_at: new Date().toISOString(),
    site: { repo: SITE_REPO, branch: 'main', url: `https://${owner.toLowerCase()}.github.io/${repo}/` },
  }, null, 2)}\n`);
  return 'binding written from kit-google.json';
}

// ---------------------------------------------------------------- the site repository

const gh = (args, input) => {
  const out = execFileSync('gh', ['api', ...args, ...(input ? ['--input', '-'] : [])], { encoding: 'utf8', input: input ? JSON.stringify(input) : undefined });
  return out.trim() ? JSON.parse(out) : null;
};
const blobSha = (buf) => createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
function files(dir, rel = '') {
  return readdirSync(path.join(dir, rel)).flatMap((n) => {
    const p = rel ? `${rel}/${n}` : n;
    return statSync(path.join(dir, p)).isDirectory() ? files(dir, p) : [p];
  });
}
/**
 * plan_apply adds kit/<version>/ to the site only when it is missing, since a released version never changes. A
 * build that is not released yet keeps its version number, so files left by an earlier build are dropped first and
 * the site serves this build.
 */
function dropStaleKit() {
  const head = gh([`repos/${SITE_REPO}/git/ref/heads/main`]).object.sha;
  const tree = gh([`repos/${SITE_REPO}/git/commits/${head}`]).tree.sha;
  const prefix = `kit/${KIT_VERSION}/`;
  const remote = new Map(gh([`repos/${SITE_REPO}/git/trees/${tree}?recursive=1`]).tree.filter((e) => e.type === 'blob' && e.path.startsWith(prefix)).map((e) => [e.path.slice(prefix.length), e]));
  if (!remote.size) return `no ${prefix} yet`;
  const local = files(path.join(DIST, 'site')).filter((p) => !p.startsWith('shell.'));
  const same = local.length === remote.size && local.every((p) => remote.get(p)?.sha === blobSha(readFileSync(path.join(DIST, 'site', p))));
  if (same) return `${prefix} is this build`;
  const next = gh(['-X', 'POST', `repos/${SITE_REPO}/git/trees`], { base_tree: tree, tree: [...remote.values()].map((e) => ({ path: e.path, mode: e.mode, type: 'blob', sha: null })) }).sha;
  const commit = gh(['-X', 'POST', `repos/${SITE_REPO}/git/commits`], { message: `rehearsal: drop ${prefix} from an earlier build`, tree: next, parents: [head] }).sha;
  gh(['-X', 'PATCH', `repos/${SITE_REPO}/git/refs/heads/main`], { sha: commit });
  return `dropped ${remote.size} files of an earlier build`;
}

/** Waits until GitHub Pages serves event.json at `revision` (U16: about 30 seconds). */
async function waitForPages(url, revision) {
  const started = Date.now();
  for (;;) {
    const res = await fetch(`${url}event.json?t=${Date.now()}`, { cache: 'no-store' }).catch(() => null);
    const got = res?.ok ? await res.json().catch(() => null) : null;
    if (got?.revision === revision) return { seconds: Math.round((Date.now() - started) / 1000), event: got };
    if (Date.now() - started > 10 * 60_000) throw new Error(`Pages still serves revision ${got?.revision ?? 'none'} after 10 minutes`);
    await new Promise((r) => setTimeout(r, 5000));
  }
}

// ---------------------------------------------------------------- the participant

/** A real ID token for the test participant: the keychain's refresh token on the sign-in web client (SPEC 8.7 #6). */
async function idToken() {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: conf.participant_login.client_id, client_secret: keychain('participant-client-secret'), refresh_token: keychain('participant-refresh-token'), grant_type: 'refresh_token' }),
  });
  const j = await res.json();
  must(j.id_token, `token endpoint: HTTP ${res.status} ${j.error ?? ''}`);
  const claims = JSON.parse(Buffer.from(j.id_token.split('.')[1], 'base64url').toString('utf8'));
  hide(claims.email, '<email>');
  hide(claims.sub, '<sub>');
  return { token: j.id_token, email: claims.email };
}

/** A participant request as the site sends it (packages/backend/CLAUDE.md "요청 형식"): text/plain, redirects followed. */
async function participant(url, token, action, payload, nonce = randomBytes(18).toString('base64url')) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action, id_token: token, nonce, ...(payload ? { payload } : {}) }) });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${action}: HTTP ${res.status}, not JSON`);
  }
}

/** Answers for every question of the public event.json, made up by type, and every consent at its version. */
function application(event, name) {
  const answers = {};
  for (const f of event.intake.fields) {
    const value = { text: name, textarea: '리허설용 가짜 답입니다.', tel: '010-0000-0000', github: 'shk-rehearsal', number: 1, date: iso(Date.now()).slice(0, 10), single: f.options?.[0], multi: f.options?.slice(0, 1) }[f.type];
    if (value !== undefined) answers[f.key] = f.format === 'email' ? 'rehearsal@example.com' : f.format === 'url' ? 'https://example.com' : f.format === 'digits' ? '12345678' : value;
  }
  // The kit's own consent age_14_plus (version "1") is always asked (packages/backend/CLAUDE.md).
  const accepted = Object.fromEntries([['age_14_plus', '1'], ...(event.intake.consents ?? []).map((c) => [c.key, c.version])]);
  return { track: Object.keys(event.tracks)[0], answers, accepted };
}

// ---------------------------------------------------------------- runs

async function standing() {
  const home = path.join(KIT, 'rehearsal', 'home');
  mkdirSync(path.join(home, 'events', EVENT), { recursive: true });
  const server = await startServer(home);
  let pagesSeconds = null;
  try {
    await step('작업 폴더와 바인딩', () => seedBinding(home));
    await step('대회 설정(setup_wizard init, 모집 기간을 지금으로)', () => writeEvent(server, home, EVENT, SITE_REPO.split('/')[0]).then(() => 'event.yaml'));
    await step('참가자 로그인 클라이언트 ID(setup_wizard google 페이지)', () => putClientId(server, EVENT, conf.participant_login.client_id).then(() => 'config.json and site.google_client_id'));

    await step('백엔드를 이번 빌드로(backend_plan upgrade → plan_apply)', async () => {
      const { plan, applied } = await planAndApply(server, 'backend_plan', { event: EVENT, action: 'upgrade' });
      if (applied) must(/Health answered: kit \S+, script matches(?!.*DIFFERS)/.test(applied.applied.at(-1)?.note ?? ''), `health: ${notes(applied)}`);
      return `${plan.changes.map((c) => c.op).join(', ') || 'nothing to do'} | ${notes(applied)}`;
    });
    await step('doctor backend: health와 sha256', async () => {
      for (let i = 0; ; i++) {
        const d = await server.call('doctor', { event: EVENT, section: 'backend' });
        if (d.switching && i < 3) {
          await new Promise((r) => setTimeout(r, 60_000));
          continue;
        }
        must(!d.problems?.length && d.sha256?.match && d.operator_request === 'ok' && d.health?.self_test, `doctor backend: ${JSON.stringify(d)}`);
        return { kit: d.health.kit, sha256: d.sha256.files, missing_scopes: d.health.missing_scopes, self_test: d.health.self_test };
      }
    });

    await step('사이트의 키트 파일을 이번 빌드로', dropStaleKit);
    await step('_config와 event.json을 같은 revision으로(event_plan → plan_apply)', async () => {
      const { plan, applied } = await planAndApply(server, 'event_plan', { event: EVENT });
      must(applied, 'event_plan had nothing to publish');
      return `${plan.changes.map((c) => c.summary ?? c.op).join(' | ')} | ${notes(applied)}`;
    });
    const drift = await step('doctor drift: 시트와 사이트의 revision과 hash', async () => {
      const d = await server.call('doctor', { event: EVENT, section: 'drift' });
      must(d.in_sync && d.sheet?.revision === d.site?.revision, `doctor drift: ${JSON.stringify(d)}`);
      return { sheet: d.sheet, site: d.site };
    });
    const revision = drift.sheet.revision;
    const site = JSON.parse(readFileSync(path.join(home, 'events', EVENT, 'binding.json'), 'utf8')).site.url;
    let served;
    await step('Pages 반영 대기', async () => {
      served = await waitForPages(site, revision);
      pagesSeconds = served.seconds;
      const html = await fetch(`${site}?t=${Date.now()}`).then((r) => r.text());
      must(html.includes(`kit/${KIT_VERSION}/`), 'the site page does not load this kit version');
      const js = await fetch(`${site}kit/${KIT_VERSION}/app.js?t=${Date.now()}`).then((r) => r.text());
      must(js === readFileSync(path.join(DIST, 'site', 'app.js'), 'utf8'), `kit/${KIT_VERSION}/app.js on Pages is not this build`);
      must(JSON.stringify(served.event).includes(conf.participant_login.client_id), 'event.json has no sign-in client id');
      return { revision, seconds: served.seconds };
    });

    const url = conf.backend.web_app_url;
    let token, email;
    await step('시험 참가자 ID 토큰(refresh token)', async () => {
      ({ token, email } = await idToken());
      return 'id token for the sign-in client';
    });
    const app = application(served.event, '리허설 참가자');
    await step('참가자 me(지난 리허설 신청이 있으면 취소)', async () => {
      const me = await participant(url, token, 'me');
      must(me.ok && me.recruit === 'open', `me: ${JSON.stringify(me)}`);
      if (me.application && me.application.status !== 'cancelled') must((await participant(url, token, 'cancel', {})).ok, 'cancel of the last rehearsal failed');
      return { recruit: me.recruit, before: me.application?.status ?? null };
    });
    await step('참가자 apply', async () => {
      const r = await participant(url, token, 'apply', app);
      must(r.ok, `apply: ${JSON.stringify(r)}`);
      const me = await participant(url, token, 'me');
      must(me.application?.status === 'applied' && me.application.track === app.track, `me after apply: ${JSON.stringify(me)}`);
      return { status: me.application.status, track: me.application.track, consents: me.application.consents };
    });
    await step('참가자 update(같은 nonce 두 번은 한 번만)', async () => {
      const nonce = randomBytes(18).toString('base64url');
      const changed = { ...app, answers: { ...app.answers, [served.event.intake.fields[0].key]: '리허설 참가자 수정' } };
      const first = await participant(url, token, 'update', changed, nonce);
      const again = await participant(url, token, 'update', changed, nonce);
      must(first.ok && JSON.stringify(first) === JSON.stringify(again), `update: ${JSON.stringify(first)} / ${JSON.stringify(again)}`);
      const me = await participant(url, token, 'me');
      must(me.application?.answers?.[served.event.intake.fields[0].key] === '리허설 참가자 수정', 'me after update shows the old answer');
      return { status: me.application.status, updated: true, same_nonce: 'same answer' };
    });
    await step('참가자 cancel과 다시 apply', async () => {
      must((await participant(url, token, 'cancel', {})).ok, 'cancel failed');
      const cancelled = await participant(url, token, 'me');
      must(cancelled.application?.status === 'cancelled', `me after cancel: ${JSON.stringify(cancelled)}`);
      must((await participant(url, token, 'apply', app)).ok, 'apply after cancel failed');
      return { after_cancel: 'cancelled', again: 'applied' };
    });
    await step('선발 상태 바꾸기(participants_plan status accepted → plan_apply)', async () => {
      const { plan, applied } = await planAndApply(server, 'participants_plan', { event: EVENT, action: 'status', status: 'accepted', emails: [email] });
      must(applied, `participants_plan: ${JSON.stringify(plan)}`);
      const me = await participant(url, token, 'me');
      must(me.application?.status === 'accepted', `me after accepted: ${JSON.stringify(me.application?.status)}`);
      return { plan: plan.changes.map((c) => c.summary).join(' | '), me: me.application.status };
    });
    await step('doctor 전체(backend, drift, roster)', async () => {
      const out = {};
      for (const section of ['backend', 'drift', 'roster']) {
        const d = await server.call('doctor', { event: EVENT, section });
        must(!d.problems?.length, `doctor ${section}: ${JSON.stringify(d)}`);
        out[section] = 'ok';
      }
      return out;
    });
  } catch {
    // the failed step is in the record
  } finally {
    await server.close();
    save('standing', { pages_seconds: pagesSeconds, prompts: server.prompts.length });
  }
}

/** backend_plan create in a new work folder: real clasp makes a sheet and a project, then health sees no approval. */
async function create() {
  const home = path.join(KIT, 'rehearsal', `create-${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString('hex')}`);
  const event = 'create-check';
  mkdirSync(home, { recursive: true });
  const server = await startServer(home);
  try {
    await step('대회 설정(setup_wizard init)', () => writeEvent(server, home, event, SITE_REPO.split('/')[0]).then(() => 'event.yaml'));
    await step('google_preflight', async () => {
      const p = await server.call('google_preflight', { event });
      must(p.ready, `google_preflight: ${JSON.stringify(p.checks)}`);
      return p.checks;
    });
    await step('backend_plan create → plan_apply(시트, 프로젝트, push, 버전, 배포, health)', async () => {
      const { plan, applied } = await planAndApply(server, 'backend_plan', { event, action: 'create' });
      must(/Not approved yet/.test(applied.applied.at(-1)?.note ?? ''), `health: ${notes(applied)}`);
      return `${plan.changes.map((c) => c.op).join(', ')} | ${notes(applied)}`;
    });
    await step('승인 전 판정(익명 GET이 HTTP 403)', async () => {
      const b = JSON.parse(readFileSync(path.join(home, 'events', event, 'binding.json'), 'utf8'));
      hide(b.web_app_url, '<new web app>');
      hide(b.script_id, '<new script>');
      hide(b.sheet_id, '<new sheet>');
      hide(b.deployment_id, '<new deployment>');
      const res = await fetch(b.web_app_url, { redirect: 'manual' });
      must(res.status === 403, `GET answered HTTP ${res.status}`);
      const d = await server.call('doctor', { event, section: 'backend' });
      must(d.health === 'approval_needed', `doctor: ${JSON.stringify(d)}`);
      console.log(`\n  다음: 시트 https://docs.google.com/spreadsheets/d/${b.sheet_id}/edit 에서 SimpleHackathon › 연결을 눌러 승인하고 코드를 받은 뒤\n  npm run rehearsal:google -- --connect ${home} <코드>`);
      return { status: res.status, doctor: d.health };
    });
  } catch {
    // the failed step is in the record
  } finally {
    await server.close();
    save('create');
  }
}

/** The connection code on setup_wizard's page (with the web app address for Tier 0), then doctor section backend. */
async function connectSteps(server, event, code, url) {
  await step('연결 코드(setup_wizard google 페이지)', async () => {
    const page = await server.call('setup_wizard', { action: 'google', event });
    const html = await fetch(page.url).then((r) => r.text());
    const state = html.match(/name="state" value="([\w-]+)"/)?.[1];
    must(!url || html.includes('name="web_app_url"'), 'the page did not ask for the web app address');
    const res = await fetch(`${page.url}connect`, { method: 'POST', body: new URLSearchParams({ state, code, ...(url ? { web_app_url: url } : {}) }) });
    const body = await res.text();
    must(res.status === 200, `connect: HTTP ${res.status} ${body.replace(/<[^>]+>/g, ' ').slice(0, 300)}`);
    return body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  });
  await step('doctor backend', async () => {
    const d = await server.call('doctor', { event, section: 'backend' });
    must(!d.problems?.length && d.sha256?.match && d.operator_request === 'ok', `doctor backend: ${JSON.stringify(d)}`);
    return { health: d.health, sha256: d.sha256.match, operator_request: d.operator_request };
  });
}
function hideBinding(home, event) {
  const file = path.join(home, 'events', event, 'binding.json');
  if (!existsSync(file)) return;
  const b = JSON.parse(readFileSync(file, 'utf8'));
  hide(b.web_app_url, '<new web app>');
  hide(b.script_id, '<new script>');
  hide(b.sheet_id, '<new sheet>');
  hide(b.deployment_id, '<new deployment>');
}

/** After the sheet menu 연결 of the --create backend: the code on setup_wizard's page, then doctor passes. */
async function connect(home, code) {
  const event = 'create-check';
  must(existsSync(path.join(home, 'events', event, 'binding.json')), `${home} has no ${event} backend`);
  hideBinding(home, event);
  const server = await startServer(home);
  try {
    await connectSteps(server, event, code);
  } catch {
    // the failed step is in the record
  } finally {
    await server.close();
    save('connect');
  }
}

// ---------------------------------------------------------------- Tier 0 (SPEC 8.2, 8.3, PROV-6, Q4)

const TEMPLATE_DIR = path.join(KIT, 'tier0-template');
const TEMPLATE_TITLE = 'SimpleHackathon 템플릿';
const clasp = (args, cwd) => execFileSync('npx', ['-y', '@google/clasp@3.4.1', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const copyUrl = () => `https://docs.google.com/spreadsheets/d/${conf.tier0.sheet_id}/copy`;

/** dist/backend/ as this build ships it, each file checked against dist/SHA256SUMS (BE-8). */
function backendFiles() {
  const sums = new Map(readFileSync(path.join(DIST, 'SHA256SUMS'), 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(66).trim(), l.slice(0, 64)]));
  return ['Core.gs', 'Rules.gs', 'Build.gs', 'appsscript.json'].map((name) => {
    const source = readFileSync(path.join(DIST, 'backend', name), 'utf8');
    must(sha256(source) === sums.get(`backend/${name}`), `backend/${name} does not match dist/SHA256SUMS`);
    return { name, source };
  });
}

/**
 * The template sheet in the kit account: made once, then each release puts that build's backend code into its bound
 * project and reads it back. A /copy of the sheet takes the project's current files with it. Making the link public
 * is the owner's step (CLAUDE.md "소유자 승인이 필요한 일"), so this never touches sharing.
 */
async function template() {
  mkdirSync(path.join(TEMPLATE_DIR, 'src'), { recursive: true });
  try {
    await step('템플릿 시트(키트 계정)', () => {
      if (conf.tier0?.script_id) {
        writeFileSync(path.join(TEMPLATE_DIR, '.clasp.json'), JSON.stringify({ scriptId: conf.tier0.script_id, rootDir: 'src' }));
        return 'already there';
      }
      clasp(['create-script', '--type', 'sheets', '--title', TEMPLATE_TITLE, '--rootDir', 'src'], TEMPLATE_DIR);
      const made = JSON.parse(readFileSync(path.join(TEMPLATE_DIR, '.clasp.json'), 'utf8'));
      conf.tier0 = { script_id: made.scriptId, sheet_id: Array.isArray(made.parentId) ? made.parentId[0] : made.parentId };
      must(conf.tier0.script_id && conf.tier0.sheet_id, 'clasp made no sheet-bound project');
      writeFileSync(path.join(KIT, 'kit-google.json'), `${JSON.stringify(conf, null, 2)}\n`);
      return 'created';
    });
    hide(conf.tier0.script_id, '<template script>');
    hide(conf.tier0.sheet_id, '<template sheet>');
    const files = backendFiles();
    const kit = /"kit":\s*"([^"]+)"/.exec(files.find((f) => f.name === 'Build.gs').source)?.[1];
    await step(`코드 넣기(Build.gs kit ${kit})`, () => {
      must(kit === KIT_VERSION, `Build.gs says kit ${kit}, the package is ${KIT_VERSION}: npm run build`);
      const src = path.join(TEMPLATE_DIR, 'src');
      for (const f of readdirSync(src)) rmSync(path.join(src, f), { recursive: true });
      for (const f of files) writeFileSync(path.join(src, f.name), f.source);
      return clasp(['push', '--force'], TEMPLATE_DIR).trim().split('\n').at(-1);
    });
    await step('되읽기(clasp pull, 파일별 sha256)', () => {
      const back = path.join(TEMPLATE_DIR, 'pulled');
      rmSync(back, { recursive: true, force: true });
      mkdirSync(path.join(back, 'src'), { recursive: true });
      writeFileSync(path.join(back, '.clasp.json'), JSON.stringify({ scriptId: conf.tier0.script_id, rootDir: 'src' }));
      clasp(['pull'], back);
      const got = new Map(readdirSync(path.join(back, 'src')).map((f) => [f.replace(/\.js$/, '.gs'), readFileSync(path.join(back, 'src', f), 'utf8')]));
      must(got.size === files.length, `the project has ${[...got.keys()].join(', ')}`);
      for (const f of files) {
        const same = f.name.endsWith('.json') ? JSON.stringify(JSON.parse(got.get(f.name) ?? 'null')) === JSON.stringify(JSON.parse(f.source)) : got.get(f.name) === f.source;
        must(same, `${f.name} in the template differs from dist/backend/${f.name}`);
      }
      return Object.fromEntries(files.map((f) => [f.name, sha256(f.source).slice(0, 12)]));
    });
    console.log(`\n  템플릿 복사 링크(공개는 소유자 승인 뒤): ${copyUrl()}`);
  } catch {
    // the failed step is in the record
  } finally {
    save('template');
  }
}

/**
 * The Tier 0 path after a person did its steps (SPEC 8.3): made a copy with the template's /copy link, deployed the
 * copy as a web app from its editor (Execute as: Me, Who has access: Anyone) and ran the copy's sheet menu 연결.
 * A new event takes the address and the code on setup_wizard's page, and doctor checks the copy runs this build.
 */
async function tier0(url, code) {
  const home = path.join(KIT, 'rehearsal', `tier0-${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString('hex')}`);
  const event = 'tier0-check';
  hide(url, '<new web app>');
  mkdirSync(home, { recursive: true });
  const server = await startServer(home);
  try {
    await step('대회 설정(setup_wizard init)', () => writeEvent(server, home, event, SITE_REPO.split('/')[0]).then(() => 'event.yaml'));
    await connectSteps(server, event, code, url);
    hideBinding(home, event);
    await step('바인딩(provisioning_mode tier0)', () => {
      const b = JSON.parse(readFileSync(path.join(home, 'events', event, 'binding.json'), 'utf8'));
      must(b.provisioning_mode === 'tier0' && b.script_id && b.sheet_id && b.deployment_id, `binding: ${JSON.stringify(Object.keys(b))}`);
      return { provisioning_mode: b.provisioning_mode, kit: b.kit };
    });
  } catch {
    // the failed step is in the record
  } finally {
    await server.close();
    save('tier0');
  }
}

const [mode, ...rest] = process.argv.slice(2);
if (!mode) await standing();
else if (mode === '--create') await create();
else if (mode === '--connect' && rest.length === 2) await connect(path.resolve(rest[0]), rest[1]);
else if (mode === '--template') await template();
else if (mode === '--tier0' && rest.length === 2) await tier0(rest[0], rest[1]);
else fail('usage: npm run rehearsal:google [-- --create | -- --connect <folder> <code> | -- --template | -- --tier0 <web app address> <code>]');
process.exit(steps.every((s) => s.ok) ? 0 : 1);
