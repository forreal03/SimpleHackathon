// Helpers of scripts/third-party.mjs, which writes THIRD_PARTY_LICENSES (plain text) at build time.
import { describe, expect, it } from "vitest";
import { authorName, stripHtmlComments } from "../scripts/third-party.mjs";

describe("third-party notices", () => {
  it("reads the author's name the way npm does", () => {
    expect(authorName("Jane Doe <jane@example.com> (https://example.com)")).toBe("Jane Doe");
    expect(authorName("Jane Doe (https://example.com) <jane@example.com>")).toBe("Jane Doe");
    expect(authorName({ name: "Jane Doe", email: "jane@example.com" })).toBe("Jane Doe");
    expect(authorName("Jane Doe")).toBe("Jane Doe");
    // Nothing after the first "<" or "(" is kept, however the brackets are nested or left open.
    expect(authorName("Jane <<x>y> Doe")).toBe("Jane");
    expect(authorName("Jane (a (b) c")).toBe("Jane");
    expect(authorName("<jane@example.com>")).toBeUndefined();
    expect(authorName(undefined)).toBeUndefined();
  });

  it("drops HTML comments from a README section", () => {
    expect(stripHtmlComments("a<!-- x -->b<!--\ny\n-->c")).toBe("abc");
    expect(stripHtmlComments("a <!-- not closed\nMIT")).toBe("a ");
    expect(stripHtmlComments("a --> b <!- c")).toBe("a --> b <!- c");
    expect(stripHtmlComments("<!-- a <!-- b --> c")).toBe(" c");
  });
});
