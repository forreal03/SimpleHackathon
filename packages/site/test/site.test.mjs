import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { it } from "node:test";
import { gzipSync } from "node:zlib";
import { buildRuntime } from "../../core/scripts/build-runtime.mjs";
import { violations } from "../../../scripts/runtime-lint.mjs";
import { strings } from "../scripts/build.mjs";
import { createShells } from "../src/shell.mjs";
import { primaryFor, renderHome } from "../src/home.js";
import { dateLabel, safeUrl } from "../src/ui.js";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const demo = JSON.parse(read("../demo/event.json"));
demo.kit = { version: "0.3.0" };

it("shells escape public text, include OG and alternate links, and resolve inside a project Pages site", () => {
  const event = structuredClone(demo);
  event.site.title = '<img src=x onerror="x">';
  const result = createShells({ event, strings, baseUrl: "https://example.com/site/", demo: true, endpoint: "https://example.com/" });
  assert.equal(Object.keys(result).length, 5);
  const rules = result["rules/index.html"];
  assert.match(rules, /og:title.*&lt;img src=x onerror=&quot;x&quot;&gt;/);
  assert.match(rules, /hreflang="en" href="https:\/\/example.com\/site\/rules\/\?lang=en"/);
  assert.match(rules, /src="\.\.\/kit\/0\.3\.0\/app\.js"/);
  assert.match(rules, /data-endpoint="" data-demo/);
  assert.doesNotMatch(rules, /<img|fonts\.googleapis\.com/);
});

it("homepage primary action follows the recruitment phase and application status", () => {
  for (const phase of ["before", "open", "closed"]) {
    assert.equal(primaryFor(phase, false), phase === "open" ? "cta.apply" : null);
    assert.equal(primaryFor(phase, true), "cta.view_application");
  }
});

it("policy links allow only absolute HTTP and HTTPS URLs", () => {
  for (const link of ["javascript:alert(1)", "data:text/html,hi", "//example.com"]) assert.equal(safeUrl(link), null);
  for (const link of ["http://example.com/", "https://example.com/"]) assert.equal(safeUrl(link), link);
});

it("dates include an event-time label only when the viewer is in a different time zone", () => {
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const date = "2027-03-06T09:00:00+09:00";
  const event = { event: { timezone: zone } };
  const ctx = { event, lang: "ko", t: (_, { local, event }) => local + " (" + event + ")" };
  assert.equal(dateLabel(ctx, date), new Intl.DateTimeFormat("ko", { dateStyle: "medium", timeStyle: "short" }).format(new Date(date)));
  event.event.timezone = zone === "Asia/Seoul" ? "America/New_York" : "Asia/Seoul";
  assert.ok(dateLabel(ctx, date).endsWith(event.event.timezone + ")"));
});

it("runtime lint catches configuration leaking into runtime code", () => {
  assert.equal(violations('const event = "2027-01-03T01:00:00Z";').length, 1);
  assert.equal(violations('fetch("https://google.com.example.com/")').length, 1);
  assert.equal(violations('const title = "대회";').length, 1);
  assert.deepEqual(violations('fetch("https://accounts.google.com/")'), []);
  assert.deepEqual(violations('{"title":"대회"}', { strings: true }), []);
});

it("site stays under the JS, CSS, shell and first view budgets including rules", async () => {
  const path = new URL("../src/", import.meta.url);
  const js = readdirSync(path).filter(file => file.endsWith(".js")).map(file => read("../src/" + file));
  const css = ["theme.css", "tokens.css"].map(file => read("../assets/" + file));
  const lines = files => files.join("\n").trimEnd().split("\n").length;
  const raw = files => files.reduce((total, file) => total + Buffer.byteLength(file), 0);
  const gzip = files => files.reduce((total, file) => total + gzipSync(file).length, 0);
  const shells = createShells({ event: demo, strings, demo: true });
  assert.ok(lines(js) <= 1200 && raw(js) <= 45000);
  assert.ok(lines(css) <= 600 && raw(css) <= 25000);
  for (const shell of Object.values(shells)) assert.ok(lines([shell]) <= 150);
  const rules = (await buildRuntime({ write: false }))["rules.min.js"];
  for (const lang of ["ko", "en"]) {
    const first = [shells["index.html"], ...css, rules, read("../demo/event.json"),
      ...["app", "ui", "home"].map(file => read("../src/" + file + ".js")), read("../i18n/" + lang + ".json")];
    assert.ok(raw(first) <= 100000 && gzip(first) <= 35000, `${raw(first)} B raw · ${gzip(first)} B gzip`);
  }
});

const [major, minor, patch] = process.versions.node.split(".").map(Number);
const modern = major >= 26 || major === 24 && minor >= 15 || major === 22 && (minor > 22 || minor === 22 && patch >= 2);
it("both example projections render sections in order and honor coming_soon", { skip: !modern }, async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("", { runScripts: "outside-only" });
  dom.window.SHK = dom.window.eval((await buildRuntime({ write: false }))["rules.min.js"] + "\nSHK");
  const previous = { document: globalThis.document, Node: globalThis.Node, window: globalThis.window, SHK: globalThis.SHK };
  Object.assign(globalThis, { document: dom.window.document, Node: dom.window.Node, window: dom.window, SHK: dom.window.SHK });
  try {
    const noAmount = structuredClone(demo);
    noAmount.tracks.build.prizes.push({ place: 2, teams: 1 });
    for (const [lang, amount] of [["ko", "300,000원"], ["en", "KRW 300,000"]]) {
      const blocks = renderHome({ event: noAmount, lang, t: (key, params) => strings[lang][key]?.replace(/\{(\w+)\}/g, (_, p) => params?.[p]), url: p => p });
      const awards = blocks.find(block => block?.id === "prizes").querySelectorAll("li");
      assert.ok(awards[0].textContent.endsWith(amount));
      assert.ok(!awards[1].textContent.endsWith(" · "));
    }
    for (const name of ["reference", "company"]) {
      const event = JSON.parse(read("../../core/test/__snapshots__/" + name + ".event.json"));
      event.site.sections = [{ id: "about", coming_soon: true }];
      const blocks = renderHome({ event, lang: "en", t: (key, params) => strings.en[key]?.replace(/\{(\w+)\}/g, (_, p) => params?.[p]), url: p => p });
      assert.deepEqual(blocks.filter(block => block?.id).map(block => block.id).slice(0, 3), ["about", "tracks", "schedule"]);
      assert.match(blocks[0].textContent, /Coming soon/);
    }
  } finally {
    dom.window.dispatchEvent(new dom.window.Event("pagehide"));
    dom.window.close();
    Object.assign(globalThis, previous);
  }
});
