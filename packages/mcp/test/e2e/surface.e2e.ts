// B1: the built bundle shows 14 tools with the expected input schemas, and the 0.2.0 -> 0.3.0 name table, to a 2025
// client and to a 2026-07-28 client alike.
import { describe, it } from "vitest";
import { startServer } from "./harness.js";
import { expectSurface } from "./surface.js";

describe("tool surface of dist/index.js", () => {
  it.each(["2025", "2026"] as const)("lists the 14 tools, their input schemas and the name table (%s protocol)", async (era) => {
    const server = await startServer({ era });
    try {
      await expectSurface(server.client);
    } finally {
      await server.close();
    }
  });
});
