// Reading YAML files and resolving `extends` (design doc 6.2).
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import type { Diagnostic } from "./check.js";
import type { ConfigLayer } from "./locked.js";
import { MergeError, merge } from "./merge.js";
import { ConfigFileSchema, HEADER_KEYS, KOREAN_ERRORS, parseResolved, schemaDiagnostics, type ResolvedConfig } from "./schema.js";

/** A file read while loading, with its raw text. */
export interface SourceFile {
  path: string;
  text: string;
}

export interface LoadOptions {
  /** Folder holding `profiles/` (and `events/`). Default: inferred from `<home>/events/<id>/event.yaml`. */
  home?: string;
  /** Text to use for the entry file instead of reading it (an edit not saved yet). */
  entryText?: string;
  /** Texts to use for other files of the chain by absolute path (a profile edit not saved yet, SPEC CFG-3). */
  texts?: Readonly<Record<string, string>>;
}

export interface LoadResult {
  /** Null when loading failed; `diagnostics` says why. */
  config: ResolvedConfig | null;
  /** Every file read, the entry file first. */
  files: SourceFile[];
  /** V13 (extends) and schema problems. */
  diagnostics: Diagnostic[];
  /** Site images with the layer file that set them, for V22 (design doc 10.3). */
  assets?: AssetRef[];
}

/** Config keys that hold a site image (design doc 10.3 IMAGE_KEYS, as far as this config shape has them). */
export const IMAGE_KEYS = ["site.logo", "site.theme.logo", "site.theme.hero"] as const;

/** An image value and the layer file that wrote it; a relative path is resolved against that file's folder. */
export interface AssetRef {
  key: (typeof IMAGE_KEYS)[number];
  value: string;
  file: string | null;
}

/** Deepest allowed parent: the entry file is depth 0. */
export const MAX_EXTENDS_DEPTH = 5;

/** Most files one load reads, counting a file again each time the chain reaches it (diamonds). */
export const MAX_EXTENDS_FILES = 50;

/** Bundled presets: src/config/presets, copied to dist/config/presets by the build. */
export const PRESETS_DIR = fileURLToPath(new URL("./presets/", import.meta.url));

/** Preset and profile names; also keeps references inside their folders. */
const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/;

/** How a file is named in messages: `preset:<name>` for bundled presets, relative when under the cwd. */
export function displayPath(file: string): string {
  if (path.dirname(file) === path.resolve(PRESETS_DIR)) return `preset:${path.basename(file, ".yaml")}`;
  const relative = path.relative(process.cwd(), file);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative : file;
}

/**
 * Loads an event (or profile) file and merges its `extends` chain, parents first: each parent's
 * own chain is expanded in place, so the layers merge in the order a reader would apply them.
 */
export function loadConfig(file: string, options: LoadOptions = {}): LoadResult {
  const entry = path.resolve(file);
  const loader: Loader = { home: options.home ? path.resolve(options.home) : inferHome(entry), files: [], diagnostics: [], reads: 0, entry, entryText: options.entryText, texts: options.texts };
  const read = readLayers(loader, entry, [], null);
  if (!read) return { config: null, files: loader.files, diagnostics: loader.diagnostics };

  let merged: unknown = {};
  const notes: Diagnostic[] = [];
  const assets = new Map<string, AssetRef>();
  for (const layer of read.layers) {
    const site = isRecord(layer.data) ? layer.data.site : undefined;
    if (isRecord(site)) {
      const theme = isRecord(site.theme) ? site.theme : {};
      for (const key of IMAGE_KEYS) {
        const holder = key.startsWith("site.theme.") ? theme : site;
        const prop = key.slice(key.lastIndexOf(".") + 1);
        if (!Object.hasOwn(holder, prop)) continue;
        const value = holder[prop];
        if (typeof value === "string") assets.set(key, { key, value, file: layer.file });
        else assets.delete(key);
      }
    }
    // A preset, bundled or written locally with kind: preset, may set add-on options but not switch one on:
    // that is the organizer's choice (SPEC 7.6 #12, ADD-2, 15.1).
    const addons = isRecord(layer.data) && isRecord(layer.data.addons) ? layer.data.addons : {};
    if (path.dirname(layer.file) === path.resolve(PRESETS_DIR) || layer.kind === "preset") {
      for (const [id, entry] of Object.entries(addons)) {
        if (isRecord(entry) && entry.enabled === true) {
          notes.push({ id: "V14", severity: "error", path: `${displayPath(layer.file)}: addons.${id}.enabled`, message: `preset은 add-on을 켤 수 없습니다(${id}). add-on은 profile이나 event에서 켭니다.` });
        }
      }
    }
    const dropped = replacedEligibility(merged, layer.data);
    if (dropped > 0) {
      notes.push({
        id: "V13",
        code: "ELIGIBILITY_REPLACED",
        severity: "info",
        path: `${displayPath(layer.file)}: intake.eligibility`,
        message: `위 층의 자격 규칙 ${dropped}개가 이 목록으로 바뀌어 적용되지 않습니다. 위 층의 규칙을 남기려면 eligibility: { append: [ ... ] }로 적어 주세요.`,
      });
    }
    try {
      merged = merge(merged, layer.data);
    } catch (e) {
      if (!(e instanceof MergeError)) throw e;
      return { config: null, files: loader.files, diagnostics: [...loader.diagnostics, { id: "MERGE", severity: "error", path: e.path, message: `${displayPath(layer.file)}: ${e.message}` }] };
    }
  }
  const { config, diagnostics } = parseResolved({ schema: 2, kind: read.kind, ...(merged as object) });
  return { config, files: loader.files, diagnostics: [...loader.diagnostics, ...notes, ...diagnostics], assets: [...assets.values()] };
}

/** How many eligibility rules of the layers above `layer` a plain list in `layer` drops (V13 info, SPEC 19.4 Q15 ⑨). */
function replacedEligibility(above: unknown, layer: unknown): number {
  const rules = (value: unknown): unknown => (isRecord(value) && isRecord(value.intake) ? value.intake.eligibility : undefined);
  const before = rules(above);
  return Array.isArray(rules(layer)) && Array.isArray(before) ? before.length : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface Loader {
  home: string | undefined;
  files: SourceFile[];
  diagnostics: Diagnostic[];
  /** Files read so far, see MAX_EXTENDS_FILES. */
  reads: number;
  entry?: string;
  entryText?: string | undefined;
  texts?: Readonly<Record<string, string>> | undefined;
}

/** Where a reference points, and the preset major it asks for. */
interface Target {
  file: string;
  ref: string;
  major: number | null;
}

/** `<home>` when the file sits at `<home>/events/<id>/<file>`. */
function inferHome(file: string): string | undefined {
  const events = path.dirname(path.dirname(file));
  return path.basename(events) === "events" ? path.dirname(events) : undefined;
}

function v13(loader: Loader, file: string, message: string): null {
  loader.diagnostics.push({ id: "V13", severity: "error", path: displayPath(file), message });
  return null;
}

/** The layers of `file` in merge order, or null when anything in its chain is broken. */
function readLayers(loader: Loader, file: string, chain: readonly string[], target: Target | null): { kind: string; layers: ConfigLayer[] } | null {
  const from = chain.length > 0 ? ` (${displayPath(chain[chain.length - 1]!)}의 extends: ${target?.ref})` : "";
  if (chain.includes(file)) return v13(loader, file, `extends가 순환합니다: ${[...chain, file].map(displayPath).join(" → ")}`);
  if (chain.length > MAX_EXTENDS_DEPTH) return v13(loader, file, `extends가 ${MAX_EXTENDS_DEPTH}단계보다 깊습니다: ${[...chain, file].map(displayPath).join(" → ")}`);
  // Reported once; every read after the limit stops here, so the work stays bounded.
  if (++loader.reads > MAX_EXTENDS_FILES) {
    return loader.reads === MAX_EXTENDS_FILES + 1 ? v13(loader, file, `extends로 읽는 파일이 ${MAX_EXTENDS_FILES}개를 넘습니다. 같은 부모를 여러 경로로 거치지 않게 extends를 줄여 주세요.`) : null;
  }

  let text: string;
  try {
    text = file === loader.entry && loader.entryText !== undefined ? loader.entryText : loader.texts && Object.hasOwn(loader.texts, file) ? loader.texts[file]! : readFileSync(file, "utf8");
  } catch {
    return v13(loader, file, `파일을 찾을 수 없습니다: ${displayPath(file)}${from}`);
  }
  if (!loader.files.some((f) => f.path === file)) loader.files.push({ path: file, text });

  let data: unknown;
  try {
    data = YAML.parse(text);
  } catch (e) {
    loader.diagnostics.push({ id: "YAML", severity: "error", path: displayPath(file), message: `YAML 문법 오류입니다. ${(e as Error).message}` });
    return null;
  }
  if (isV010(data)) {
    loader.diagnostics.push({
      id: "SCHEMA",
      code: "V010_FORMAT",
      severity: "error",
      path: displayPath(file),
      message: "MCP 0.1.0 형식의 event.yaml입니다. v2 형식으로 옮겨야 합니다(simple-hackathon migrate <파일> --from 0.1.0 --out <폴더>).",
    });
    return null;
  }
  const header = ConfigFileSchema.safeParse(data ?? {}, KOREAN_ERRORS);
  if (!header.success) {
    loader.diagnostics.push(...schemaDiagnostics(header.error.issues, [], displayPath(file)));
    return null;
  }
  if (target?.major != null && header.data.version !== target.major) {
    return v13(loader, file, `${target.ref}를 찾았지만 이 preset의 major 버전은 ${header.data.version}입니다.`);
  }

  const layers: ConfigLayer[] = [];
  let broken = false;
  const refs = header.data.extends === undefined ? [] : typeof header.data.extends === "string" ? [header.data.extends] : header.data.extends;
  const parents: string[] = [];
  for (const ref of refs) {
    const parent = resolveRef(loader, ref, file);
    const again = parent !== null && parents.includes(parent.file);
    if (again) v13(loader, file, `extends에 같은 파일을 두 번 적었습니다: ${ref}`);
    if (parent) parents.push(parent.file);
    const read = parent && !again && readLayers(loader, parent.file, [...chain, file], parent);
    if (read) layers.push(...read.layers);
    else broken = true;
  }
  if (broken) return null;
  const own = Object.fromEntries(Object.entries(data as Record<string, unknown>).filter(([k]) => !(HEADER_KEYS as readonly string[]).includes(k)));
  layers.push({ file, data: own, kind: header.data.kind });
  return { kind: header.data.kind, layers };
}

/**
 * An MCP 0.1.0 event.yaml: no `schema`, and `event_id` at the top (design doc 8.4). Reported as one
 * diagnostic instead of dozens of unknown keys.
 */
function isV010(data: unknown): boolean {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return false;
  return !Object.hasOwn(data, "schema") && Object.hasOwn(data, "event_id");
}

/** `preset:<name>@<major>`, `profile:<name>`, or a path relative to the referring file. */
function resolveRef(loader: Loader, ref: string, from: string): Target | null {
  if (ref.startsWith("preset:")) {
    const m = /^preset:([^@]+)@(\d+)$/.exec(ref);
    if (!m || !NAME_RE.test(m[1]!)) return v13(loader, from, `preset 참조는 preset:<이름>@<major>로 적습니다: ${ref}`);
    return { file: path.join(path.resolve(PRESETS_DIR), `${m[1]}.yaml`), ref, major: Number(m[2]) };
  }
  if (ref.startsWith("profile:")) {
    const name = ref.slice("profile:".length);
    if (!NAME_RE.test(name)) return v13(loader, from, `profile 이름은 영문 소문자, 숫자, -, _로 적습니다: ${ref}`);
    if (!loader.home) return v13(loader, from, `${ref}를 찾을 home 폴더를 모릅니다. 이벤트 파일을 <home>/events/<id>/event.yaml에 두거나 --home을 주세요.`);
    return { file: path.join(loader.home, "profiles", `${name}.yaml`), ref, major: null };
  }
  return { file: path.resolve(path.dirname(from), ref), ref, major: null };
}
