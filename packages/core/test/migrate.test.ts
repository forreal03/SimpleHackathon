// migrateV010 and `simple-hackathon migrate` (CFG-8, design doc 11.6).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { runCli } from "../src/cli.js";
import { checkConfig } from "../src/config/check.js";
import { migrateV010 } from "../src/config/migrate.js";
import { parseResolved } from "../src/config/schema.js";

const EXAMPLE = readFileSync(new URL("../../mcp/config/event.example.yaml", import.meta.url), "utf8");

describe("migrateV010", () => {
  const { data, diagnostics } = migrateV010(EXAMPLE);

  it("moves every 0.1.0 key to its v2 place", () => {
    expect(data).toMatchObject({
      schema: 2,
      kind: "event",
      event: { id: "example", timezone: "Asia/Seoul" },
      github: { org: "your-hackathon-org", team_name: "Team{team_no}" },
      roster: { source: "google_sheets", participants_tab: "웹신청" },
      tracks: {
        hackathon: { name: "hackathon", order: 1, id: "H", aliases: ["해커톤"], teams: ["11-20"], submit_deadline: "2027-01-01T10:00:00+09:00", team_size: { min: 2, max: 6 } },
        assignment: { name: "assignment", order: 2, id: "A", aliases: ["구현과제", "구현 과제"], teams: ["01-10"] },
      },
      repo: { visibility: "private", readme_required_sections: ["서비스 링크", "기술 스택", "구현한 기능", "못 한 것"] },
      reviewers: { expires_at: "2026-12-31T18:00:00+09:00" },
      schedule: { main: { start: "2026-12-31T09:00:00+09:00", submit_deadline: "2027-01-01T10:00:00+09:00" } },
      app_policy: "../../policies/app-policy.yaml",
      addons: { github_ops: { enabled: true, write_delay_ms: 1000 }, integrity_check: { enabled: true, late_push: { enabled: true } }, apps_review: { enabled: true } },
    });
    expect(diagnostics.map((d) => [d.severity, d.code, d.path])).toEqual([
      ["info", "MIGRATE_TODO", "event.name"],
      ["info", "ROSTER_MCP_ONLY", "roster"],
      ["info", "MIGRATE_TODO", "intake.fields"],
      ["info", "MIGRATE_TODO", "privacy"],
      ["info", "MIGRATE_TODO", "scoring.criteria"],
    ]);
  });

  it("gives a layer the v2 schema reads; check then asks for what 0.1.0 never had", () => {
    const { config, diagnostics: schema } = parseResolved(data);
    expect(schema).toEqual([]);
    const errors = checkConfig(config!, { files: [] }).filter((d) => d.severity === "error");
    expect(errors.map((d) => d.path)).toContain("privacy.purpose");
  });

  it("keeps template repos and deadline switches out of the public tracks, and raises a short write delay", () => {
    // "Web App" is not a track id, so the lower-cased short id W becomes the id and the old key a name and alias.
    const text = `event_id: t-1\nwrite_delay_ms: 200\ngithub: { org: o }\ntracks:\n  Web App: { id: W, template: o/tpl, freeze_enabled: false }\nschedule: { prep_enabled: true, freeze_enabled: false }\n`;
    const r = migrateV010(text);
    expect(r.data).toMatchObject({
      tracks: { w: { name: "Web App", id: "W", aliases: ["Web App"] } },
      addons: { github_ops: { write_delay_ms: 1000, templates: { w: "o/tpl" } }, integrity_check: { late_push: { enabled: false, tracks: { w: false } }, prep: { from: null } } },
    });
    expect(r.diagnostics.filter((d) => d.severity !== "info" || d.code === "FREEZE_ALWAYS_ON").map((d) => d.code)).toEqual(["WRITE_DELAY_RAISED", "FREEZE_ALWAYS_ON", "FREEZE_ALWAYS_ON"]);
  });

  it("refuses files that are not 0.1.0", () => {
    expect(migrateV010("schema: 2\nkind: event\n").yaml).toBeNull();
    expect(migrateV010("event_id: [\n").diagnostics[0]!.id).toBe("YAML");
  });
});

describe("simple-hackathon migrate", () => {
  it("writes <out>/events/<id>/event.yaml once and does not overwrite it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "shk-migrate-"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const src = path.join(dir, "old.yaml");
      writeFileSync(src, EXAMPLE);
      expect(await runCli(["migrate", src, "--from", "0.1.0", "--out", dir])).toBe(0);
      const written = YAML.parse(readFileSync(path.join(dir, "events", "example", "event.yaml"), "utf8"));
      expect(written.schema).toBe(2);
      expect(await runCli(["migrate", src, "--from", "0.1.0", "--out", dir])).toBe(1);
      expect(await runCli(["migrate", src, "--out", dir])).toBe(2);
    } finally {
      log.mockRestore();
      err.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
