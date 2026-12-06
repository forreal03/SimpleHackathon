#!/usr/bin/env node
// The `simple-hackathon` command from core's own dist (repository use). The npm package runs the same runCli from
// the MCP bundle (SPEC 18.1); the commands live in cli-run.ts so that importing them starts nothing.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runCli } from "./cli-run.js";

export { runCli };

/** True when this file is the program (`node dist/cli.js`, or the bin link npm makes for it). */
function isMain(): boolean {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMain()) process.exitCode = await runCli(process.argv.slice(2));
