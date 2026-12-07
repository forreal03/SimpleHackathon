#!/usr/bin/env node
// A static import, so the bundle keeps only runCli of core's exports. Core does not load node:sqlite.
import { runCli } from "@simple-hackathon/core";

// node:sqlite still prints an ExperimentalWarning on Node 22/24. It goes to stderr, but keep the logs clean.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const msg = typeof warning === "string" ? warning : warning?.message;
  if (msg?.includes("SQLite is an experimental feature")) return;
  return (emitWarning as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

// The CLI is this same file (SPEC 18.1): any argument (`npx simple-hackathon-ops-mcp check event.yaml`), or the
// `simple-hackathon` bin, runs core's commands. MCP clients start the server with no argument. The bin is
// dist/cli.js, which only imports this file: its link is named simple-hackathon, and on Windows npm's shim runs
// dist/cli.js itself.
const cli = process.argv.slice(2);
if (cli.length > 0 || /[\\/](?:simple-hackathon|cli\.js)$/.test(process.argv[1] ?? "")) {
  process.exitCode = await runCli(cli);
} else {
  // serveStdio (SDK v2, MCP-10) takes clients of the 2025 and the 2026-07-28 protocol alike: the opening message picks
  // the era and one server from the factory serves that connection.
  const { serveStdio } = await import("@modelcontextprotocol/server/stdio");
  const { createServer, VERSION } = await import("./server.js");

  serveStdio(() => createServer());
  console.error(`[simple-hackathon-ops] v${VERSION} ready on stdio (home: ${process.env.HACKATHON_OPS_HOME ?? process.cwd()})`);
}
