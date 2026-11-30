// The add-on registry's `since` (design doc 9.1, D99): which add-ons this kit version holds.
import { describe, expect, it } from "vitest";
import { addonNotShippedMessage, addonShipped, listAddons } from "../src/addons/registry.js";

describe("addonShipped (D99)", () => {
  it("holds the GitHub add-ons from 0.3.0 and nothing else yet", () => {
    expect(listAddons().filter((a) => a.since !== null).map((a) => [a.id, a.since])).toEqual([
      ["github_ops", "0.3.0"],
      ["integrity_check", "0.3.0"],
      ["apps_review", "0.3.0"],
    ]);
  });

  it("compares x.y.z as numbers", () => {
    expect(addonShipped("github_ops", "0.3.0")).toBe(true);
    expect(addonShipped("github_ops", "0.10.0")).toBe(true);
    expect(addonShipped("github_ops", "0.2.9")).toBe(false);
    expect(addonShipped("popular_vote", "9.9.9")).toBe(false);
    expect(addonShipped("nope", "1.0.0")).toBe(false);
  });

  it("says when an add-on comes", () => {
    expect(addonNotShippedMessage("github_ops")).toBe("GitHub org 운영(github_ops)은(는) 키트 0.3.0부터 쓸 수 있습니다.");
    expect(addonNotShippedMessage("popular_vote")).toBe("인기투표(popular_vote)은(는) 이 키트 버전에 아직 들어 있지 않습니다.");
  });
});
