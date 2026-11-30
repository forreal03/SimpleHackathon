// Helpers for the tools on the v2 config: a home folder with the reference example, and an MCP client on the server.
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createServer } from "../src/server.js";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** A home folder holding the reference example (event example-2027, profile example-univ). */
export function exampleHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), "hackathon-ops-v2-"));
  cpSync(path.join(REPO, "examples", "reference-2track"), home, { recursive: true });
  return home;
}

/** Connects a client to a new server with HACKATHON_OPS_HOME at `home`; `elicitation` answers the approval prompt. */
export async function connectTo(home: string, elicitation: "approve" | "decline" | null = null) {
  const previous = process.env.HACKATHON_OPS_HOME;
  process.env.HACKATHON_OPS_HOME = home;
  const server = createServer();
  const client = new Client({ name: "test", version: "0.0.0" }, { capabilities: elicitation ? { elicitation: {} } : {} });
  const prompts: string[] = [];
  if (elicitation) {
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      prompts.push(req.params.message);
      return elicitation === "approve" ? { action: "accept", content: { approve: true } } : { action: "decline" };
    });
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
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
