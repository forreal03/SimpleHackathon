import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";
import { DEV_GITIGNORE, exportDev, trackedInDev } from "../src/config/export.js";
import { EXAMPLES, buildExample, type ExampleName } from "./examples.js";

let out = "";
let lines: string[] = [];
beforeEach(() => {
  out = mkdtempSync(path.join(tmpdir(), "shk-cli-"));
  lines = [];
  const capture = (...args: unknown[]) => void lines.push(args.join(" "));
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(out, { recursive: true, force: true });
});

describe("simple-hackathon CLI on the examples", () => {
  for (const name of ["reference", "company"] as ExampleName[]) {
    it(`check exits 0 for ${name}`, async () => {
      expect(await runCli(["check", EXAMPLES[name]])).toBe(0);
      const roster = name === "reference" ? [expect.stringMatching(/^WARN +ROSTER_DEPRECATED +roster: /)] : [];
      expect(lines).toEqual([expect.stringMatching(/^INFO {2}V3 +scoring\.criteria: /), ...roster, `검사 결과: 오류 0개, 경고 ${roster.length}개, 정보 1개`]);
    });

    it(`build writes event.json for ${name} into the site folder, revision first`, async () => {
      const dir = path.join(out, "site");
      expect(await runCli(["build", EXAMPLES[name], "--site", dir])).toBe(0);
      const written = readFileSync(path.join(dir, "event.json"), "utf8");
      expect(JSON.parse(written)).toEqual({ revision: 0, ...buildExample(name).eventJson });
      expect(Object.keys(JSON.parse(written))[0]).toBe("revision");
      expect(written.endsWith("}\n")).toBe(true);
      expect(readdirSync(dir)).toEqual(["event.json"]);
      expect(lines.at(-1)).toMatch(/^event\.json을 썼습니다: .*event\.json$/);
      expect(await runCli(["build", EXAMPLES[name], "--site", dir, "--revision", "3"])).toBe(0);
      expect(JSON.parse(readFileSync(path.join(dir, "event.json"), "utf8")).revision).toBe(3);
    });

    it(`check --json prints one JSON document for ${name}`, async () => {
      expect(await runCli(["check", EXAMPLES[name], "--json"])).toBe(0);
      expect(lines).toHaveLength(1);
      const doc = JSON.parse(lines[0]!);
      expect(doc.summary).toEqual({ errors: 0, warnings: name === "reference" ? 1 : 0, infos: 1 });
      expect(doc.diagnostics[0]).toMatchObject({ id: "V3", severity: "info", path: "scoring.criteria" });
    });
  }
});

describe("simple-hackathon CLI errors", () => {
  it("exits 1 with the diagnostics when check finds an error, and build writes nothing", async () => {
    const home = path.join(out, "home");
    mkdirSync(path.join(home, "events", "bad"), { recursive: true });
    const file = path.join(home, "events", "bad", "event.yaml");
    writeFileSync(file, "schema: 2\nkind: event\nevent: { id: bad-1, name: Bad }\nprivacy: { purpose: 확인, items: [email], refusal: 불가, contact: 운영진 }\n");
    expect(await runCli(["check", file])).toBe(1);
    expect(lines).toContain("ERROR V7         privacy.retention.days_after_event: 개인정보 고지에 보유기간이(가) 없습니다. privacy.retention.days_after_event를 적어 주세요. 개인정보 보호법이 목적·항목·보유기간·거부 시 불이익·문의처의 고지를 요구합니다.");
    expect(await runCli(["build", file, "--site", path.join(out, "site")])).toBe(1);
    expect(lines.at(-1)).toBe("오류가 있어 event.json을 만들지 않았습니다.");
    lines = [];
    expect(await runCli(["check", file, "--json"])).toBe(1);
    expect(JSON.parse(lines.join("\n")).summary.errors).toBeGreaterThan(0);
    expect(existsSync(path.join(out, "site"))).toBe(false);
  });

  it("stops at check for a formula no team reaches, which build could not compile", async () => {
    const file = path.join(out, "event.yaml");
    const body = "intake: { fields: [ { key: 성함, type: text, roster: name } ] }\ntracks: { a: { name: A } }\nscoring: { criteria: [ { key: x, name: X, max: 10 } ], formula: 'judge +', overrides: [ { when: { track: a }, formula: judge } ] }\n";
    writeFileSync(file, `schema: 2\nkind: event\nevent: { id: shadow-1, name: Shadow }\n${body}`);
    expect(await runCli(["check", file])).toBe(1);
    expect(lines).toContain("ERROR V4         scoring.formula: 8번째 글자 근처: 식이 끝나기 전에 값(숫자, 변수, 함수, 괄호)이 하나 더 와야 합니다.");
  });

  it("exits 1 with a message, and writes nothing, when build fails after check passed", async () => {
    const file = path.join(out, "profile.yaml");
    writeFileSync(file, "schema: 2\nkind: profile\nintake: { fields: [ { key: 성함, type: text, roster: name } ] }\n");
    expect(await runCli(["check", file])).toBe(0);
    const site = path.join(out, "site");
    expect(await runCli(["build", file, "--site", site])).toBe(1);
    expect(lines.at(-1)).toBe("event.json을 만들지 못했습니다: event.json은 kind: event이고 event.id가 있는 설정에서만 만듭니다.");
    expect(existsSync(site)).toBe(false);
  });

  it("exits 1 when the file cannot be loaded", async () => {
    expect(await runCli(["check", path.join(out, "missing.yaml")])).toBe(1);
    expect(lines[0]).toMatch(/^ERROR V13 +.*missing\.yaml: 파일을 찾을 수 없습니다/);
  });

  it("passes --home on to the loader", async () => {
    const reference = path.dirname(path.dirname(path.dirname(EXAMPLES.reference)));
    const moved = path.join(out, "event.yaml");
    writeFileSync(moved, readFileSync(EXAMPLES.reference));
    expect(await runCli(["check", moved])).toBe(1);
    expect(await runCli(["check", moved, "--home", reference])).toBe(0);
  });

  it("exits 2 with the usage for bad arguments", async () => {
    const bad = [[], ["lint", "x.yaml"], ["check"], ["check", "a.yaml", "b.yaml"], ["build", "a.yaml"], ["check", "a.yaml", "--home"], ["check", "a.yaml", "--fast"],
      ["check", "a.yaml", "--site", "x"], ["build", "a.yaml", "--site", "x", "--revision", "-1"], ["build", "a.yaml", "--site", "x", "--json"], ["toString", "a.yaml"]];
    for (const argv of bad) {
      lines = [];
      expect(await runCli(argv), argv.join(" ")).toBe(2);
      expect(lines.join("\n")).toContain("사용법:");
    }
  });

  it("refuses build --out, which became --site before the CLI first shipped (design doc 11.5)", async () => {
    expect(await runCli(["build", EXAMPLES.company, "--out", path.join(out, "site")])).toBe(2);
    expect(lines[0]!.split("\n")[0]).toBe("--out은 --site로 바뀌었습니다. event.json을 쓸 사이트 폴더를 --site <dir>로 적어 주세요.");
    expect(existsSync(path.join(out, "site"))).toBe(false);
  });
});

describe("simple-hackathon export --dev (MODE-2)", () => {
  it("copies the work folder, tracks only the config sources and never copies secrets.env", async () => {
    const home = path.join(out, "home");
    const ev = path.join(home, "events", "corp-hack-2027");
    cpSync(path.resolve(import.meta.dirname, "../../../examples/company-internal"), home, { recursive: true });
    writeFileSync(path.join(home, "secrets.env"), "GITHUB_APP_PRIVATE_KEY=fake\n");
    writeFileSync(path.join(home, "config.json"), '{"mode":"developer"}');
    writeFileSync(path.join(ev, "binding.json"), '{"BACKEND_SCRIPT_ID":"script-test-0001"}');
    writeFileSync(path.join(ev, "roster.csv"), "email\nkim@example.com\n");
    writeFileSync(path.join(ev, "state.db"), "");
    mkdirSync(path.join(ev, "applied"));
    writeFileSync(path.join(ev, "applied", "_config.json"), "{}");
    const repo = path.join(out, "repo");
    expect(await runCli(["export", "--dev", repo, "--home", home])).toBe(0);
    const out1 = exportDev(home, path.join(out, "repo2"));
    expect(out1.tracked.sort()).toEqual(["events/corp-hack-2027/event.yaml", "profiles/example-corp.yaml"]);
    expect(out1.ignored.sort()).toEqual(["config.json", "events/corp-hack-2027/applied/_config.json", "events/corp-hack-2027/binding.json", "events/corp-hack-2027/roster.csv", "events/corp-hack-2027/state.db"]);
    expect(out1.skipped).toEqual(["secrets.env"]);
    expect(existsSync(path.join(repo, "secrets.env"))).toBe(false);
    expect(readFileSync(path.join(repo, ".gitignore"), "utf8")).toBe(DEV_GITIGNORE);
    expect(await runCli(["check", path.join(repo, "events/corp-hack-2027/event.yaml")])).toBe(0);
    // git itself agrees with trackedInDev about the .gitignore. A git hook (pre-push runs this test) sets GIT_DIR and
    // friends for the repository being pushed; without clearing them, these commands would work on that repository.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" });
    git("init", "-q");
    git("add", "-A");
    const staged = git("ls-files").trim().split("\n").sort();
    expect(staged).toEqual([".gitignore", "events/corp-hack-2027/event.yaml", "profiles/example-corp.yaml"]);
    expect(trackedInDev("events/x/assets/logo.svg")).toBe(true);
    expect(trackedInDev("profiles/assets/roster.csv")).toBe(false);
  });

  it("refuses a folder that is not empty or sits inside the work folder, and needs --dev", async () => {
    const home = path.join(out, "home");
    cpSync(path.resolve(import.meta.dirname, "../../../examples/company-internal"), home, { recursive: true });
    expect(await runCli(["export", "--dev", path.join(home, "events"), "--home", home])).toBe(1);
    expect(await runCli(["export", "--dev", home, "--home", home])).toBe(1);
    expect(await runCli(["export", path.join(out, "x"), "--home", home])).toBe(2);
    expect(lines.join("\n")).toMatch(/작업 폴더 밖에 있어야/);
  });
});
