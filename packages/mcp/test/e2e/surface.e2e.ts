// B1: the built bundle shows 14 tools (16 with the add-on tools) with the expected input schemas, and the
// 0.2.0 -> 0.3.0 name table, to a 2025 client and to a 2026-07-28 client alike. The add-on tools come and go with
// the work folder's config and the client hears notifications/tools/list_changed (ADD-6).
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { exampleHome, startServer } from "./harness.js";
import { ADDON_TOOLS, expectSurface } from "./surface.js";

const ADDONS_ON = "  github_ops: { enabled: true }\n  integrity_check: { enabled: true }\n  apps_review: { enabled: true }\n";

describe("tool surface of dist/index.js", () => {
  it.each(["2025", "2026"] as const)("lists the 16 tools, their input schemas and the name table (%s protocol)", async (era) => {
    const server = await startServer({ era });
    try {
      await expectSurface(server.client);
    } finally {
      await server.close();
    }
  });

  it.each(["2025", "2026"] as const)("lists 18 with the add-ons on and follows the config (%s protocol)", async (era) => {
    const home = exampleHome();
    const file = path.join(home, "events", "example-2027", "event.yaml");
    const before = readFileSync(file, "utf8");
    writeFileSync(file, before.replace("  github_ops: { enabled: true }\n", ADDONS_ON));
    const server = await startServer({ era, home });
    try {
      let changed = 0;
      server.client.setNotificationHandler("notifications/tools/list_changed", async () => void changed++);
      // 2026-07-28 delivers list changes only on a subscriptions/listen stream; 2025 sends them unasked.
      const sub = era === "2026" ? await server.client.listen({ toolsListChanged: true }) : null;
      await expectSurface(server.client, true);
      writeFileSync(file, before);
      await server.call("setup_status");
      await vi.waitFor(() => expect(changed).toBeGreaterThan(0));
      const names = (await server.client.listTools()).tools.map((t) => t.name);
      expect(names).toHaveLength(16);
      for (const name of ADDON_TOOLS) expect(names).not.toContain(name);
      await sub?.close();
    } finally {
      await server.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
