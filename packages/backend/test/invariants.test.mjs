// Locked invariants (SPEC 15.1) that the backend keeps. core's test/locked-invariants.test.ts names them and points
// here; each test is named by the invariant's sentence.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { backend, BUILT } from "./helpers.mjs";

describe("locked invariants of the backend", () => {
  it("배포된 백엔드 코드의 sha256이 키트 릴리스와 같다", () => {
    const sums = Object.fromEntries(BUILT.SHA256SUMS.trim().split("\n").map((l) => l.split("  ").reverse()));
    for (const name of ["Core.gs", "Rules.gs"]) assert.equal(createHash("sha256").update(BUILT[name]).digest("hex"), sums[name], name);
    assert.deepEqual(backend().get().json.sha256, { "Core.gs": sums["Core.gs"], "Rules.gs": sums["Rules.gs"] });
  });
});
