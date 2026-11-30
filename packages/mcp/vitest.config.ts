// Tests import core from its source, as the type check (tsconfig.json "paths") and the bundle do, so they
// run before anything is built.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@simple-hackathon/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)) } },
});
