import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { it } from "node:test";
import { backend, connectOwner, signed, tabAt, BUILT } from "../../backend/test/helpers.mjs";
import { claims, fakeGoogle, TEST_CLIENT_ID } from "../../backend/test/fake-google.mjs";
import { startFakeWebapp } from "../../backend/test/fake-webapp.mjs";
import { strings } from "../scripts/build.mjs";
import { participant } from "../src/me.js";

const [major, minor, patch] = process.versions.node.split(".").map(Number);
const modern = major >= 26 || major === 24 && minor >= 15 || major === 22 && (minor > 22 || minor === 22 && patch >= 2);

async function until(find) {
  for (let n = 0; n < 150; n++) {
    const result = find();
    if (result) return result;
    await delay(10);
  }
  assert.fail(document.querySelector("main").textContent);
}

it("fake Google and HTTP web app: apply, lost response retry, reload, edit, cancel and sign out", { skip: !modern }, async () => {
  const { JSDOM } = await import("jsdom");
  const now = Date.parse("2027-05-11T12:00:00+09:00");
  const before = Date.now;
  Date.now = () => now;
  const google = fakeGoogle({ now: () => now });
  const gas = backend({ now, fetch: (url, init) => google.fetch(url, init) });
  const owner = connectOwner(gas);
  const tab = tabAt(1, event => { event.site.google_client_id = TEST_CLIENT_ID; });
  assert.equal(gas.post(signed(owner, { type: "config_put", tab }, { ts: now })).json.ok, true);
  const webapp = await startFakeWebapp(gas);
  const dom = new JSDOM("<main></main>", { runScripts: "outside-only", url: "https://example.com/apply/?lang=en" });
  dom.window.SHK = dom.window.eval(BUILT["Rules.gs"] + "\nSHK");
  dom.window.confirm = () => true;
  const bindings = { window: dom.window, document: dom.window.document, Node: dom.window.Node, location: dom.window.location,
    history: dom.window.history, SHK: dom.window.SHK, localStorage: dom.window.localStorage };
  const old = Object.fromEntries(Object.keys(bindings).map(key => [key, globalThis[key]]));
  Object.assign(globalThis, bindings);
  const fetch = globalThis.fetch;
  let drop = true;
  globalThis.fetch = async (url, init) => {
    assert.equal(init.headers["Content-Type"], "text/plain");
    assert.equal(url, webapp.url);
    const response = await fetch(url, init);
    if (drop && JSON.parse(init.body).action === "apply") {
      drop = false;
      await response.text();
      throw Error("response lost");
    }
    return response;
  };
  const main = document.querySelector("main");
  const user = claims("worker@example.com", "sub-worker", { name: "Example User" }, now);
  const signIn = (_, mount, receive) => {
    const button = document.createElement("button");
    button.textContent = "Fake GIS";
    button.onclick = () => receive(google.sign(user), user);
    mount.replaceChildren(button);
  };
  const t = (key, params = {}) => (strings.en[key] ?? key).replace(/\{(\w+)\}/g, (_, p) => params[p] ?? "");
  const ctx = { page: "apply", main, t, lang: "en", event: tab.config, endpoint: webapp.url, signIn,
    url: page => "https://example.com/" + page + "/?lang=en" };
  const button = text => [...main.querySelectorAll("button")].find(control => control.textContent === text);
  const post = action => webapp.requests.filter(req => req.method === "POST").map(req => JSON.parse(req.body)).filter(req => req.action === action);
  const set = (control, value) => {
    if (control.type === "checkbox" || control.type === "radio") control.checked = value;
    else control.value = value;
    control.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };

  try {
    await participant(ctx);
    // The signed-out page has no stray text: DOM replaceChildren writes undefined as "undefined" (M3 rehearsal).
    assert.doesNotMatch(main.textContent, /undefined|null/);
    button("Fake GIS").click();
    await until(() => main.querySelector("form"));
    assert.equal(post("me").length, 1);
    const form = main.querySelector("form");
    const submit = form.querySelector("[type=submit]");
    assert.equal(submit.disabled, true);
    const textInputs = [...form.querySelectorAll("input:not([type=radio], [type=checkbox])")];
    assert.equal(textInputs[0].value, "Example User");
    for (const [i, field] of textInputs.entries()) set(field, ["Example User", "010-0000-0000", "E-1001", "Example Lab"][i]);
    set(form.querySelector("input[type=radio]"), true);
    for (const field of form.querySelectorAll("input[type=checkbox]")) set(field, true);
    assert.equal(submit.disabled, false, main.textContent);
    submit.click();
    (await until(() => button("Try again"))).click();
    await until(() => main.textContent.includes(strings.en["apply.done"]));
    assert.equal(post("apply").length, 2);
    assert.equal(post("apply")[0].nonce, post("apply")[1].nonce);
    assert.equal(post("me").length, 1);
    assert.equal(gas.sheets.get("participants").getLastRow(), 2);

    await participant({ ...ctx, page: "me" });
    button("Fake GIS").click();
    (await until(() => button(strings.en["cta.edit_before_close"]))).click();
    assert.equal(post("me").length, 2);
    const edit = main.querySelector("form");
    set(edit.querySelector("input"), "Edited User");
    edit.querySelector("[type=submit]").click();
    await until(() => main.textContent.includes(strings.en["apply.saved"]));
    assert.match(main.textContent, /Edited User/);
    button(strings.en["apply.cancel"]).click();
    await until(() => main.textContent.includes(strings.en["apply.cancelled"]));
    assert.equal(post("cancel").length, 1);
    assert.equal(post("me").length, 2);
    button(strings.en["cta.apply"]).click();
    set(main.querySelector("form input"), "Private draft");
    assert.equal(localStorage.length, 1);
    button(strings.en["login.sign_out"]).click();
    assert.equal(localStorage.length, 0);
  } finally {
    globalThis.fetch = fetch;
    Date.now = before;
    Object.assign(globalThis, old);
    dom.window.close();
    await webapp.close();
  }
});
