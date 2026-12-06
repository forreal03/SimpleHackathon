// Runs the built CLI (dist/cli.js) on both examples and loads the built runtime bundles in an
// empty vm context, the way Apps Script sees it. Usage: npm run build && node scripts/smoke.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { es2019Context } from "./es2019.mjs";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(pkg, "..", "..");
const cli = path.join(pkg, "dist", "cli.js");
const examples = [
  path.join(repo, "examples", "reference-2track", "events", "example-2027", "event.yaml"),
  path.join(repo, "examples", "company-internal", "events", "corp-hack-2027", "event.yaml"),
];
const out = mkdtempSync(path.join(tmpdir(), "shk-smoke-"));

try {
  for (const file of examples) {
    const name = path.basename(path.dirname(file));
    execFileSync(process.execPath, [cli, "check", file], { stdio: "pipe" });
    execFileSync(process.execPath, [cli, "build", file, "--site", path.join(out, name)], { stdio: "pipe" });
    const json = JSON.parse(readFileSync(path.join(out, name, "event.json"), "utf8"));
    console.log(`${name}: check ok, build ok (event.json ${json.event.id}, config_hash ${json.config_hash})`);
  }

  let refused = false;
  try {
    execFileSync(process.execPath, [cli, "check", path.join(out, "missing.yaml")], { stdio: "pipe" });
  } catch (e) {
    refused = e.status === 1;
  }
  if (!refused) throw new Error("check of a missing file should exit 1");
  console.log("missing file: exit 1");

  const ctx = es2019Context();
  vm.runInContext(readFileSync(path.join(pkg, "dist", "engine.gs.js"), "utf8"), ctx);
  const reference = JSON.parse(readFileSync(path.join(out, "example-2027", "event.json"), "utf8"));
  ctx.input = JSON.stringify(reference.scoring);
  const s = vm.runInContext(
    `(() => {
      const scoring = JSON.parse(input);
      const teams = [{ id: "a", track: "hackathon", division: null }, { id: "b", track: "hackathon", division: null }];
      const sheet = (team, v) => ({ judge: "j", team, scores: { idea: v, done: v, ux: v, arch: v } });
      return SHK_ENGINE.computeTeamScores(scoring, teams, [sheet("a", 20), sheet("b", 17.5)], { a: 27, b: 9 }).map((t) => t.score).join(",");
    })()`,
    ctx,
  );
  // J = 80 with 27 of 36 votes and J = 70 with 9: 0.85 × 80 + 15 × √0.75 and 0.85 × 70 + 15 × √0.25.
  if (s !== "80.99,67") throw new Error(`runtime bundle gave ${s}, expected 80.99,67`);
  console.log(`engine.gs.js in an ES2019 context: scores ${s}`);
  for (const name of ["rules.gs.js", "rules.min.js"]) {
    const rules = es2019Context();
    vm.runInContext(readFileSync(path.join(pkg, "dist", name), "utf8"), rules);
    const self = vm.runInContext("JSON.stringify(SHK.selfTest())", rules);
    if (self !== '{"ok":true,"failures":[]}') throw new Error(`${name} selfTest: ${self}`);
    console.log(`${name} in an ES2019 context: selfTest ok`);
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
