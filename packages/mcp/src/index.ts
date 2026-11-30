#!/usr/bin/env node
// node:sqlite still prints an ExperimentalWarning on Node 22/24. It goes to stderr, but keep the logs clean.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const msg = typeof warning === "string" ? warning : warning?.message;
  if (msg?.includes("SQLite is an experimental feature")) return;
  return (emitWarning as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

// serveStdio (SDK v2, MCP-10) takes clients of the 2025 and the 2026-07-28 protocol alike: the opening message picks
// the era and one server from the factory serves that connection.
const { serveStdio } = await import("@modelcontextprotocol/server/stdio");
const { createServer, VERSION } = await import("./server.js");

serveStdio(() => createServer());
console.error(`[simple-hackathon-ops] v${VERSION} ready on stdio (home: ${process.env.HACKATHON_OPS_HOME ?? process.cwd()})`);
