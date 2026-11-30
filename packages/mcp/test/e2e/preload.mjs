// Loaded into the server under test with `node --import` (test/e2e only, never part of the bundle). It gives the
// end-to-end tests a clock they can move and keeps the server off the real network:
//
// - E2E_CLOCK_FILE: a file holding a number of milliseconds. Date.now() returns the real time plus that number,
//   read every 20 ms, and timers of a minute or more run on this moved clock instead of the real one. So a test can
//   jump 15 minutes ahead without waiting.
// - E2E_FAKE_GITHUB: base URL of the test's fake GitHub API. fetch() to https://api.github.com goes there; fetch()
//   to any other host than 127.0.0.1 fails. The server has no setting that moves the API, so production cannot.
import { readFileSync } from "node:fs";

const clockFile = process.env.E2E_CLOCK_FILE;
if (clockFile) {
  const realNow = Date.now.bind(Date);
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let offset = 0;
  const long = new Set();
  Date.now = () => realNow() + offset;
  globalThis.setTimeout = function setTimeout(fn, ms, ...args) {
    if (typeof ms !== "number" || ms < 60_000) return realSetTimeout(fn, ms, ...args);
    const timer = { due: Date.now() + ms, fn, args, unref: () => timer, ref: () => timer, hasRef: () => false, refresh: () => timer };
    long.add(timer);
    return timer;
  };
  globalThis.clearTimeout = function clearTimeout(timer) {
    if (!long.delete(timer)) realClearTimeout(timer);
  };
  setInterval(() => {
    try {
      offset = Number(readFileSync(clockFile, "utf8")) || 0;
    } catch {
      offset = 0;
    }
    for (const timer of [...long]) {
      if (Date.now() < timer.due) continue;
      long.delete(timer);
      timer.fn(...timer.args);
    }
  }, 20).unref();
}

const realFetch = globalThis.fetch;
const fakeGithub = process.env.E2E_FAKE_GITHUB;
globalThis.fetch = async function fetch(input, init) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.github.com/")) {
    if (!fakeGithub) throw new Error(`e2e: no fake GitHub for ${url}`);
    return realFetch(fakeGithub + url.slice("https://api.github.com".length), init);
  }
  if (new URL(url).hostname === "127.0.0.1") return realFetch(input, init);
  throw new Error(`e2e: the server under test may not reach ${url}`);
};
