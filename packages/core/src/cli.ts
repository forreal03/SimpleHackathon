#!/usr/bin/env node
// `simple-hackathon check <event.yaml> [--home <dir>]` and
// `simple-hackathon build <event.yaml> --out <dir> [--home <dir>]` (design doc 8.2) and
// `simple-hackathon migrate <event.yaml> --from 0.1.0 --out <dir>` (design doc 11.6) and
// `simple-hackathon export --dev <dir> [--home <dir>]` (SPEC MODE-2).
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildEventJson } from "./build/event-json.js";
import { checkFile, type Diagnostic } from "./config/check.js";
import { exportDev } from "./config/export.js";
import { displayPath } from "./config/load.js";
import { migrateV010 } from "./config/migrate.js";

const USAGE = `사용법:
  simple-hackathon check <event.yaml> [--home <dir>]               설정을 검사합니다. 오류가 있으면 exit 1
  simple-hackathon build <event.yaml> --out <dir> [--home <dir>]   검사한 뒤 <dir>/event.json을 씁니다
  simple-hackathon migrate <event.yaml> --from 0.1.0 --out <dir>   MCP 0.1.0 설정을 <dir>/events/<id>/event.yaml(v2)로 옮깁니다
  simple-hackathon export --dev <dir> [--home <dir>]               작업 폴더를 git 저장소로 쓸 <dir>에 내보냅니다(개발자 모드)`;

const LABEL = { error: "ERROR", warning: "WARN ", info: "INFO " } as const;

interface Args {
  command: string;
  file: string;
  home?: string;
  out?: string;
  from?: string;
}

/** Runs one CLI command and returns the process exit code (1 when check finds errors or build fails). */
export async function runCli(argv: readonly string[]): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    console.error(`${args}\n\n${USAGE}`);
    return 2;
  }
  if (args.command === "migrate") return migrate(args);
  if (args.command === "export") return exportCommand(args);
  const { config, diagnostics } = checkFile(args.file, { home: args.home });
  for (const d of diagnostics) console.log(`${LABEL[d.severity]} ${d.id.padEnd(6)} ${d.path}: ${d.message}`);
  const count = (s: Diagnostic["severity"]) => diagnostics.filter((d) => d.severity === s).length;
  console.log(`검사 결과: 오류 ${count("error")}개, 경고 ${count("warning")}개, 정보 ${count("info")}개`);

  if (!config || count("error") > 0) {
    if (args.command === "build") console.error("오류가 있어 event.json을 만들지 않았습니다.");
    return 1;
  }
  if (args.command === "check") return 0;

  const outFile = path.join(path.resolve(args.out!), "event.json");
  try {
    // Built before the folder is made, so a failed build leaves nothing behind.
    const text = `${JSON.stringify(buildEventJson(config), null, 2)}\n`;
    mkdirSync(path.dirname(outFile), { recursive: true });
    writeFileSync(outFile, text);
  } catch (e) {
    console.error(`event.json을 만들지 못했습니다: ${(e as Error).message}`);
    return 1;
  }
  console.log(`event.json을 썼습니다: ${displayPath(outFile)}`);
  return 0;
}

/** `migrate`: writes the converted layer to <out>/events/<id>/event.yaml, never over an existing file. */
function migrate(args: Args): number {
  let text: string;
  try {
    text = readFileSync(args.file, "utf8");
  } catch {
    console.error(`파일을 읽지 못했습니다: ${args.file}`);
    return 1;
  }
  const { yaml, data, diagnostics } = migrateV010(text);
  for (const d of diagnostics) console.log(`${LABEL[d.severity]} ${(d.code ?? d.id).padEnd(6)} ${d.path}: ${d.message}`);
  if (!yaml || !data) return 1;
  const id = String((data.event as { id: unknown }).id);
  const outFile = path.join(path.resolve(args.out!), "events", id, "event.yaml");
  if (existsSync(outFile)) {
    console.error(`이미 있는 파일은 덮어쓰지 않습니다: ${displayPath(outFile)}`);
    return 1;
  }
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, yaml);
  console.log(`v2 설정을 썼습니다: ${displayPath(outFile)}. MIGRATE_TODO를 채운 뒤 check로 검사해 주세요.`);
  return 0;
}

/** `export --dev`: the work folder (--home, else the current folder) into <dir>, with .gitignore. */
function exportCommand(args: Args): number {
  try {
    const out = exportDev(args.home ?? process.cwd(), args.file);
    console.log(`내보냈습니다: ${displayPath(path.resolve(args.file))}. git이 추적하는 설정 파일 ${out.tracked.length}개, .gitignore로 뺀 파일 ${out.ignored.length}개입니다.`);
    if (out.skipped.length) console.log(`복사하지 않은 것: ${out.skipped.join(", ")} (비밀과 링크는 옮기지 않습니다)`);
    console.log("MCP 설정의 HACKATHON_OPS_HOME을 이 폴더로 바꾸면 이 폴더가 원본이 됩니다.");
    return 0;
  } catch (e) {
    console.error(`내보내지 못했습니다: ${(e as Error).message}`);
    return 1;
  }
}

/** The parsed arguments, or what is wrong with them. */
function parseArgs(argv: readonly string[]): Args | string {
  const [command, ...rest] = argv;
  if (command !== "check" && command !== "build" && command !== "migrate" && command !== "export") return command ? `모르는 명령입니다: ${command}` : "명령이 없습니다.";
  const files: string[] = [];
  const options: { home?: string; out?: string; from?: string } = {};
  let dev = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--dev" && command === "export") {
      dev = true;
      continue;
    }
    if (arg !== "--home" && arg !== "--out" && arg !== "--from") {
      if (arg.startsWith("--")) return `모르는 옵션입니다: ${arg}`;
      files.push(arg);
      continue;
    }
    const value = rest[++i];
    if (value === undefined || value.startsWith("--")) return `${arg} 뒤에 ${arg === "--from" ? "버전" : "폴더"}을 적어 주세요.`;
    options[arg.slice(2) as "home" | "out" | "from"] = value;
  }
  if (command === "export") return !dev ? "export에는 --dev를 적어 주세요. 지금은 개발자 모드 내보내기만 있습니다." : files.length !== 1 ? "내보낼 폴더를 하나 적어 주세요." : { command, file: files[0]!, ...options };
  if (files.length !== 1) return "설정 파일(event.yaml)을 하나 적어 주세요.";
  if ((command === "build" || command === "migrate") && !options.out) return `${command}에는 --out <dir>이 있어야 합니다.`;
  if (command === "migrate" && options.from !== "0.1.0") return "migrate에는 --from 0.1.0을 적어 주세요. 지금은 0.1.0 설정만 옮깁니다.";
  return { command, file: files[0]!, ...options };
}

/** True when this file is the program (`node dist/cli.js`, or the bin link npm makes for it). */
function isMain(): boolean {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMain()) process.exitCode = await runCli(process.argv.slice(2));
