// event_get: the v2 config through core, over the MCP protocol (SPEC 12.1, tool contract tests of SPEC 16).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";
import { EVENT_YAML } from "./helpers.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** A home folder holding the reference example (event example-2027, profile example-univ). */
export function exampleHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), "hackathon-ops-v2-"));
  cpSync(path.join(REPO, "examples", "reference-2track"), home, { recursive: true });
  return home;
}

export async function connectTo(home: string) {
  const previous = process.env.HACKATHON_OPS_HOME;
  process.env.HACKATHON_OPS_HOME = home;
  const server = createServer();
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { text: string }[])[0]?.text ?? "";
    return { isError: !!res.isError, text, json: res.isError ? null : JSON.parse(text) };
  };
  return { client, call, restore: () => (previous === undefined ? delete process.env.HACKATHON_OPS_HOME : (process.env.HACKATHON_OPS_HOME = previous)) };
}

describe("event_get", () => {
  let home: string;
  let conn: Awaited<ReturnType<typeof connectTo>>;
  beforeAll(async () => {
    home = exampleHome();
    conn = await connectTo(home);
  });
  afterAll(() => {
    conn.restore();
    rmSync(home, { recursive: true, force: true });
  });

  it("is read-only and offline", async () => {
    const { tools } = await conn.client.listTools();
    const tool = tools.find((t) => t.name === "event_get")!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(tool._meta?.["anthropic/requiresUserInteraction"]).toBeUndefined();
  });

  it("returns the check result and the computed views of the reference example", async () => {
    const res = await conn.call("event_get", { event: "example-2027" });
    expect(res.isError).toBe(false);
    expect(res.json).toMatchObject({ event: "example-2027", format: "v2", check: { errors: 0 } });
    const hack = res.json.view.tracks.find((t: { id: string }) => t.id === "hackathon");
    expect(hack.places[0]).toMatchObject({ max_total: 100, method: "formula" });
    expect(hack.places[0].leaves.map((l: { share: number }) => l.share)).toEqual([25, 25, 25, 25]);
    expect(res.json.view.addons.map((a: { id: string }) => a.id)).toEqual(["github_ops", "popular_vote"]);
    expect(res.text.length).toBeLessThan(50_000);
  });

  it("lists errors with their path and gives no views", async () => {
    const dir = path.join(home, "events", "broken-2027");
    mkdirSync(dir, { recursive: true });
    const text = readFileSync(path.join(home, "events", "example-2027", "event.yaml"), "utf8")
      .replace("id: example-2027", "id: broken-2027")
      .replace('formula: "0.85 * judge', 'formula: "0.85 * nope');
    writeFileSync(path.join(dir, "event.yaml"), text);
    const res = await conn.call("event_get", { event: "broken-2027" });
    expect(res.json.view).toBeNull();
    expect(res.json.check.errors).toBeGreaterThan(0);
    expect(res.json.check.diagnostics[0]).toMatchObject({ id: "V4", severity: "error", path: "scoring.formula" });
  });

  it("refuses a config whose event.id is not its folder", async () => {
    const dir = path.join(home, "events", "other-2027");
    mkdirSync(dir, { recursive: true });
    cpSync(path.join(home, "events", "example-2027", "event.yaml"), path.join(dir, "event.yaml"));
    const res = await conn.call("event_get", { event: "other-2027" });
    expect(res.json.view).toBeNull();
    expect(res.json.check.diagnostics[0]).toMatchObject({ code: "EVENT_ID_FOLDER", path: "event.id" });
  });

  it("reports a 0.1.0 event.yaml once and points at the v2 format", async () => {
    const dir = path.join(home, "events", "test-event");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "event.yaml"), EVENT_YAML);
    const res = await conn.call("event_get", { event: "test-event" });
    expect(res.json).toMatchObject({ format: "0.1.0", view: null, check: { errors: 1 } });
    expect(res.json.check.diagnostics).toEqual([expect.objectContaining({ code: "V010_FORMAT", path: "events/test-event/event.yaml" })]);
    expect(res.json.next).toMatch(/0\.1\.0 format/);
  });

  it("is an input error for an event without a config", async () => {
    const res = await conn.call("event_get", { event: "nothing-here" });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/No config for event "nothing-here"/);
  });
});
