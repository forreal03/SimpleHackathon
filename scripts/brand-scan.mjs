#!/usr/bin/env node
// Brand scan (SPEC 18.3, appendix F): organization traces in what the kit ships or copies into an event's folder.
// Runs in CI and in `npm run release:check` (18.4 item 4). Exits 1 and lists file:line for each hit. The test
// folders are scanned too, so test data keeps to reserved names (0.3.0 release prep).
//
// It checks shapes, not a list of names: an email outside the example domains, a Google OAuth client ID, the ID
// of a Google sheet, form, document or Drive folder, and the reference case's name and site address in runtime
// code. Names of real organizations are not written here, since this file is public too. The event-value lint
// of LEAN-7 (ISO dates, other addresses, Korean outside the string tables) comes with the M3 site and backend.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ls = (...patterns) => execFileSync('git', ['ls-files', '-z', '--', ...patterns], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);

/** Shipped runtime code: what runs in an event or is served to participants. */
const RUNTIME = ['packages/*/src/**', 'packages/site/i18n/**', 'packages/site/assets/**', 'packages/forms/site/**', 'packages/forms/apps-script/**'];
/** Copied into an event's work folder or read as a template. Examples may name the reference case. */
const TEMPLATES = ['config/**', 'examples/**'];
/** Test data and fixtures: fake people get reserved names too (example.com, *.example, *.test), not real domains. */
const TESTS = ['packages/*/test/**'];

const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
/** example.com and friends, *.example and example.<anything>, the reserved *.test, *.invalid and *.localhost. */
const FAKE_DOMAIN = /^(?:[a-z0-9-]+\.)*example(?:\.[a-z.]+)?$|^(?:[a-z0-9-]+\.)*(?:test|invalid|localhost)$/i;
/** Service senders the code matches on. */
const SERVICE_EMAIL = new Set(['noreply@github.com', 'noreply@anthropic.com']);
const SHAPES = [
  ['Google OAuth client ID', /\b\d{6,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com\b/],
  ['Google 문서·시트·폼 ID', /\b(?:docs|drive)\.google\.com\/[\w/.-]*\/d\/(?:e\/)?[A-Za-z0-9_-]{25,}/],
  ['Google Drive 폴더 ID', /\bdrive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/[A-Za-z0-9_-]{25,}/],
];
const REFERENCE = [['reference case 이름', /ENDPoinT/], ['reference case 사이트 주소', /endpoint\.github\.io/i]];

const hits = [];
function scan(files, shapes) {
  for (const file of files) {
    const abs = path.join(root, file);
    if (!existsSync(abs)) continue;
    const buf = readFileSync(abs);
    if (buf.subarray(0, 8000).includes(0)) continue; // binary
    buf.toString('utf8').split('\n').forEach((line, i) => {
      if (line.includes('brand-scan: allow')) return;
      for (const m of line.matchAll(EMAIL)) {
        if (!FAKE_DOMAIN.test(m[1]) && !SERVICE_EMAIL.has(m[0].toLowerCase())) hits.push(`${file}:${i + 1} example 도메인이 아닌 이메일`);
      }
      for (const [kind, re] of shapes) if (re.test(line)) hits.push(`${file}:${i + 1} ${kind}`);
    });
  }
}
// `endpoint` is an ordinary word in code, so only the reference case's own spelling and its site address count.
scan(ls(...RUNTIME), [...SHAPES, ...REFERENCE]);
scan(ls(...TEMPLATES, ...TESTS), SHAPES);

if (hits.length) {
  console.error(`brand scan: ${hits.length}건\n  ${hits.join('\n  ')}`);
  console.error('가짜 값(example.com 등)으로 바꿔 주세요. 꼭 필요한 줄이면 그 줄에 "brand-scan: allow"를 적습니다.');
  process.exit(1);
}
console.log(`brand scan: 통과 (${ls(...RUNTIME, ...TEMPLATES, ...TESTS).length}개 파일)`);
