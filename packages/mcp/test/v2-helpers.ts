// Helpers for the tools on the v2 config: a home folder with the reference example, and an MCP client on the server.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer } from "../src/server.js";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** A home folder holding the reference example (event example-2027, profile example-univ). */
export function exampleHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), "hackathon-ops-v2-"));
  cpSync(path.join(REPO, "examples", "reference-2track"), home, { recursive: true });
  return home;
}

/**
 * Connects a client to a new server with HACKATHON_OPS_HOME at `home`; `elicitation` answers the approval prompt.
 * `era` picks the protocol: 2025 (initialize, server-to-client elicitation) or 2026-07-28 (input_required).
 */
export async function connectTo(home: string, elicitation: "approve" | "decline" | null = null, era: "2025" | "2026" = "2025") {
  const previous = process.env.HACKATHON_OPS_HOME;
  process.env.HACKATHON_OPS_HOME = home;
  const client = new Client(
    { name: "test", version: "0.0.0" },
    { capabilities: elicitation ? { elicitation: {} } : {}, ...(era === "2026" ? { versionNegotiation: { mode: { pin: "2026-07-28" as const } } } : {}) },
  );
  const prompts: string[] = [];
  if (elicitation) {
    client.setRequestHandler("elicitation/create", async (req) => {
      prompts.push(req.params.message);
      return elicitation === "approve" ? { action: "accept", content: { approve: true } } : { action: "decline" };
    });
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  // serveStdio picks the era from the opening message, as the published server does (src/index.ts).
  serveStdio(() => createServer(), { transport: a });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { text: string }[])[0]?.text ?? "";
    return { isError: !!res.isError, text, json: res.isError ? null : JSON.parse(text) };
  };
  const restore = () => {
    if (previous === undefined) delete process.env.HACKATHON_OPS_HOME;
    else process.env.HACKATHON_OPS_HOME = previous;
  };
  return { client, call, prompts, restore };
}

/** The reference example turns on popular_vote, which this kit does not ship yet (D99): tests that deploy turn it off. */
export function withoutVotes(home: string) {
  const f = path.join(home, "events", "example-2027", "event.yaml");
  writeFileSync(f, readFileSync(f, "utf8").replace(/  popular_vote: .*\n/, "").replace(/  formula: .*\n/, '  formula: "judge"\n'));
  return home;
}
