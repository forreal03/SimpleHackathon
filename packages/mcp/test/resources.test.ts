// The read-only resources of SPEC 12.1 over the MCP protocol: config JSON Schema, formula reference, current config.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rmSync } from "node:fs";
import { connectTo, exampleHome } from "./v2-helpers.js";

describe("resources", () => {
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
  const read = async (uri: string) => {
    const res = await conn.client.readResource({ uri });
    return JSON.parse((res.contents[0] as { text: string }).text);
  };

  it("lists the four fixed resources and one current config per event", async () => {
    const { resources } = await conn.client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual(["hackathon://config/current/example-2027", "hackathon://formula/reference", "hackathon://guide/tools", "hackathon://schema/decision-patch", "hackathon://schema/event"]);
    const { resourceTemplates } = await conn.client.listResourceTemplates();
    expect(resourceTemplates.map((t) => t.uriTemplate)).toEqual(["hackathon://config/current/{event}"]);
  });

  it("serves the tool guide with a section for every tool (MCP-7 keeps the descriptions short)", async () => {
    const res = await conn.client.readResource({ uri: "hackathon://guide/tools" });
    const guide = (res.contents[0] as { text: string; mimeType?: string });
    expect(guide.mimeType).toBe("text/markdown");
    const { tools } = await conn.client.listTools();
    for (const t of tools) expect(guide.text, t.name).toContain(`## ${t.name}\n`);
    expect(conn.client.getInstructions()).toContain("hackathon://guide/tools");
  });

  it("serves the layer JSON Schema and the formula reference", async () => {
    const schema = await read("hackathon://schema/event");
    expect(schema).toMatchObject({ $id: "hackathon://schema/event", $schema: "https://json-schema.org/draft/2020-12/schema" });
    expect(schema.required).toEqual(["schema", "kind"]);
    const ref = await read("hackathon://formula/reference");
    expect(ref.functions.length).toBe(11);
    expect(ref.grammar).toContain("pow     := primary");
  });

  it("serves the resolved config of the file before anything is applied, then the applied revision", async () => {
    const before = await read("hackathon://config/current/example-2027");
    expect(before).toMatchObject({ event: "example-2027", source: "file", revision: null, format: "v2", errors: 0 });
    expect(before.config.event.id).toBe("example-2027");
    const plan = await conn.call("event_plan", { event: "example-2027" });
    const applied = await conn.call("plan_apply", { event: "example-2027", plan_id: plan.json.plan_id, confirm_code: plan.json.confirm_code });
    expect(applied.isError).toBe(false);
    const after = await read("hackathon://config/current/example-2027");
    expect(after).toMatchObject({ source: "applied", revision: 1, file_check: { errors: 0 } });
  });

  it("refuses an event id outside the id rule", async () => {
    await expect(conn.client.readResource({ uri: "hackathon://config/current/..%2Fx" })).rejects.toThrow();
  });
});
