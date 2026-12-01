// `simple-hackathon export --dev <dir>` (SPEC MODE-2): copies a work folder into a folder meant to be a git
// repository and the work folder from then on. Only the config sources are tracked (profiles/, policies/,
// events/<id>/event.yaml and its assets/); binding.json, the applied revision, state.db, participant files and
// config.json are copied for the MCP to keep working but stay out of git. secrets.env is never copied.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const DEV_GITIGNORE = `# simple-hackathon export --dev (SPEC MODE-2): only the config sources are tracked.
# binding.json, secrets, the applied revision, state.db, config.json and participant files stay out of git.
/*
!/.gitignore
!/profiles/
!/policies/
!/events/
/events/*/*
!/events/*/event.yaml
!/events/*/assets/
secrets.env
binding.json
*.csv
`;

/** Never copied: secrets stay in the keychain or the old folder's secrets.env (SPEC 9.3). */
const NEVER = new Set(["secrets.env"]);

/** Whether git tracks this path (relative, with /) under DEV_GITIGNORE. */
export function trackedInDev(rel: string): boolean {
  const parts = rel.split("/");
  const name = parts[parts.length - 1]!;
  if (name === "binding.json" || name === "secrets.env" || name.toLowerCase().endsWith(".csv")) return false;
  if (parts[0] === "profiles" || parts[0] === "policies") return parts.length > 1;
  if (parts[0] !== "events" || parts.length < 3) return false;
  return (parts.length === 3 && parts[2] === "event.yaml") || (parts[2] === "assets" && parts.length > 3);
}

export interface DevExport {
  /** Paths relative to the new folder, with /. */
  tracked: string[];
  ignored: string[];
  skipped: string[];
}

const inside = (root: string, p: string) => {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** Copies `home` into `out` (a new or empty folder outside it) and writes .gitignore. Throws with a reason. */
export function exportDev(home: string, out: string): DevExport {
  const from = path.resolve(home);
  const to = path.resolve(out);
  if (!existsSync(path.join(from, "events")) && !existsSync(path.join(from, "profiles"))) throw new Error(`${from}에 events/나 profiles/가 없습니다. 작업 폴더를 적어 주세요.`);
  if (inside(from, to) || inside(to, from)) throw new Error("내보낼 폴더는 작업 폴더 밖에 있어야 하고 작업 폴더를 품지도 않아야 합니다.");
  if (existsSync(to) && readdirSync(to).length > 0) throw new Error(`${to}가 비어 있지 않습니다. 새 폴더나 빈 폴더를 적어 주세요.`);
  const result: DevExport = { tracked: [], ignored: [], skipped: [] };
  const walk = (rel: string) => {
    for (const entry of readdirSync(path.join(from, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${entry.name}` : entry.name;
      const st = lstatSync(path.join(from, r));
      if (NEVER.has(entry.name) || st.isSymbolicLink() || !(st.isFile() || st.isDirectory())) {
        result.skipped.push(r);
        continue;
      }
      if (st.isDirectory()) {
        mkdirSync(path.join(to, r), { recursive: true });
        walk(r);
        continue;
      }
      copyFileSync(path.join(from, r), path.join(to, r));
      (trackedInDev(r) ? result.tracked : result.ignored).push(r);
    }
  };
  mkdirSync(to, { recursive: true });
  walk("");
  writeFileSync(path.join(to, ".gitignore"), DEV_GITIGNORE);
  return result;
}
