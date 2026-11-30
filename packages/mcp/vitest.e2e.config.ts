// npm run smoke:e2e: the end-to-end tests of test/e2e against the built bundle (dist/index.js). They start the server
// as a child process, so run npm run build first. `npm test` (vitest.config.ts) leaves them out.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["test/e2e/**/*.e2e.ts"], testTimeout: 30_000, hookTimeout: 30_000 },
});
