// @vitest-environment jsdom
// The page (site/index.html + assets/app.js) in jsdom: demo mode, the closed period, escaping,
// and a live run against a fake Apps Script server and a fake Google sign-in.
// The sign-in test uses a fake Google ID token built at runtime; it is not a real credential.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadBackend } from "./gas-harness.mjs";

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "site");
// The same input checks as the MCP roster and the Apps Script backend (one shared list, see its _comment).
const VECTORS = JSON.parse(readFileSync(path.resolve(site, "..", "..", "core", "test", "vectors", "input-checks.json"), "utf8"));
const read = (f) => readFileSync(path.join(site, f), "utf8");
// The page's <body> without its <script> elements, taken apart by the HTML parser rather than by regular expressions.
const page = new DOMParser().parseFromString(read("index.html"), "text/html");
for (const s of page.querySelectorAll("script")) s.remove();
const body = page.body.innerHTML;
const tick = () => new Promise((r) => setTimeout(r, 0));

/** Loads the page as a visitor would: config.js (optionally changed), demo-form.js, app.js. */
async function open({ url = "/", config, demo, google } = {}) {
  window.history.replaceState(null, "", url);
  document.body.innerHTML = body;
  sessionStorage.clear();
  localStorage.clear();
  delete window.SHO;
  delete window.google;
  window.eval(read("config.js"));
  if (config) config(window.SHO_CONFIG);
  window.eval(read("demo-form.js"));
  if (demo) demo(window.SHO_DEMO_FORM);
  if (google) window.google = google;
  window.eval(read("assets/app.js"));
  await window.SHO.ready();
  await tick();
}

const $ = (sel) => document.querySelector(sel);
const fields = () => [...document.querySelectorAll("#af .fld")];
const inputs = (key) => [...document.querySelectorAll("#af [data-k]")].filter((n) => n.getAttribute("data-k") === key);

/** Types or ticks an answer the way a person would, so the page's own listeners run. */
function answer(key, value) {
  for (const n of inputs(key)) {
    if (n.type === "checkbox" || n.type === "radio") {
      if ([].concat(value).includes(n.value)) {
        n.checked = true;
        n.dispatchEvent(new Event("change", { bubbles: true }));
      }
    } else {
      n.value = value;
      n.dispatchEvent(new Event("input", { bubbles: true }));
      n.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
}
function fillAll(github = "@octocat") {
  answer("성함", "홍길동");
  answer("연락처", "010-1234-5678");
  answer("학번", "26101234");
  answer("학년", "1학년");
  answer("GitHub 아이디", github);
  answer("소속", ["동아리 A", "동아리 B"]);
  answer("희망역할", "백엔드");
  answer("기술스택 및 개발 경험", "TypeScript");
  answer("팀 보유 여부 및 팀원", "없음");
  answer("참석 불가 일정", ["모든 일정 참석 가능"]);
}

/** Text of a node as a screen reader names it: aria-hidden parts left out. */
function spoken(node) {
  const c = node.cloneNode(true);
  c.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  return c.textContent.replace(/\s+/g, " ").trim();
}
/** A small accessible-name computation: aria-labelledby, then <label for>, then a wrapping <label>. */
function accessibleName(el) {
  const ids = el.getAttribute("aria-labelledby");
  if (ids) return ids.split(/\s+/).map((id) => spoken(document.getElementById(id))).join(" ");
  const forLabel = el.id && document.querySelector(`label[for="${el.id}"]`);
  if (forLabel) return spoken(forLabel);
  const wrap = el.closest("label");
  if (wrap) return spoken(wrap);
  return el.getAttribute("aria-label") || "";
}
const described = (el) => (el.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("site in demo mode (config.js empty)", () => {
  it("draws the reference case layout from config.js and the questions, locked until sign-in", async () => {
    await open();
    expect(document.title).toBe("참가 신청 · My Hackathon");
    expect($("#brand b").textContent).toBe("My Hackathon");
    expect($("#head-stats").textContent).toContain("10.07 – 10.31");
    expect(document.querySelectorAll("#steps .slot")).toHaveLength(4);
    expect($("#steps .slot").textContent).toContain("10.31 23:59까지");
    expect(document.querySelectorAll("#notices .slot")).toHaveLength(3);
    expect(fields()).toHaveLength(8);
    expect(fields()[1].querySelector(".fld-name").textContent).toContain("GitHub 아이디");
    expect($("#af").classList.contains("locked")).toBe(true);
    expect($("#af-go").disabled).toBe(true);

    const login = $("#af-auth [data-demo]");
    login.focus();
    login.click();
    expect(document.activeElement).toBe($("#af-out"));
    expect($("#af").classList.contains("locked")).toBe(false);
    expect($("#top-auth").textContent).toContain("데모 참가자");
  });

  it("checks the GitHub id like the server and links to the profile", async () => {
    await open();
    $("#af-auth [data-demo]").click();
    answer("GitHub 아이디", "https://github.com/Octo-Cat/");
    const [gh] = inputs("GitHub 아이디");
    expect(gh.value).toBe("Octo-Cat");
    expect($('[data-gh] a').getAttribute("href")).toBe("https://github.com/Octo-Cat");
    expect(fields()[1].classList.contains("done")).toBe(true);

    answer("GitHub 아이디", "not a login!");
    expect(gh.getAttribute("aria-invalid")).toBe("true");
    expect($("[data-gh]").textContent).toContain("GitHub 아이디 형식이 아닙니다");
    expect(fields()[1].classList.contains("done")).toBe(false);

    expect(window.SHO.githubLogin("@octocat")).toBe("octocat");
    expect(window.SHO.githubLogin("-bad")).toBeNull();
    expect(window.SHO.githubLogin("a".repeat(40))).toBeNull();
  });

  it("finds fields whose keys hold quotes and backslashes", async () => {
    // The keys never go into a CSS selector string, so a quote or backslash cannot break or redirect the lookup.
    const GH = 'Git"Hub\\', ROLE = 'role\\"]', TEAM = 'team\\';
    await open({
      demo: (f) => {
        f.sections[1].fields[0].key = GH;
        f.sections[2].fields[0].key = TEAM;
        f.sections[3].fields[0].key = ROLE;
      },
    });
    $("#af-auth [data-demo]").click();
    answer(GH, "@octocat");
    expect($("[data-gh] a").getAttribute("href")).toBe("https://github.com/octocat");

    const chip = [...document.querySelectorAll(".chipin")].find((c) => c.getAttribute("data-w") === "백엔드");
    chip.click();
    expect(inputs(ROLE)[0].value).toBe("백엔드");
    expect(chip.getAttribute("aria-pressed")).toBe("true");

    answer(TEAM, ["동아리 A"]);
    answer(TEAM, ["소속 없음"]);
    expect(inputs(TEAM).filter((n) => n.checked).map((n) => n.value)).toEqual(["소속 없음"]);
  });

  it("points at the first unfinished section, then finishes with a recap", async () => {
    await open();
    expect($("#af-go").disabled).toBe(true);
    $("#af-auth [data-demo]").click();
    answer("성함", "홍길동");
    // the button stays usable so it can say what is missing
    expect($("#af-go").disabled).toBe(false);

    fillAll();
    answer("연락처", "abc");
    $("#af-go").click();
    expect($("#af-msg").textContent).toBe("01 기본 정보 — 연락처: 전화번호 형식을 확인해 주세요");
    expect(document.activeElement).toBe(inputs("연락처")[0]);
    answer("연락처", "010-1234-5678");
    expect($("#af-n").textContent).toBe("8 / 8");

    vi.spyOn(console, "log").mockImplementation(() => {});
    $("#af-go").click();
    await new Promise((r) => setTimeout(r, 750));
    expect($("#af-done").classList.contains("on")).toBe(true);
    expect(document.activeElement).toBe($("#af-done h3"));
    const recap = $("#af-done .af-recap").textContent;
    expect(recap).toContain("demo@example.com");
    expect(recap).toContain("octocat");
    expect(recap).not.toContain("010-1234-5678");
  });

  it("gives every input a name, groups the choices and marks what is required", async () => {
    await open();
    $("#af-auth [data-demo]").click();
    const all = [...document.querySelectorAll("#af input.tin, #af textarea")];
    expect(all.length).toBe(8);
    const names = Object.fromEntries(all.map((n) => [n.getAttribute("data-k"), accessibleName(n)]));
    expect(names).toEqual({
      "성함": "성함", "연락처": "연락처", "학번": "학번",
      "GitHub 아이디": "GitHub 아이디", "희망역할": "희망 역할",
      "기술스택 및 개발 경험": "기술 스택 및 개발 경험", "팀 보유 여부 및 팀원": "팀", "기타": "기타",
    });
    // the placeholder is never the only name
    for (const n of all) expect(accessibleName(n)).not.toBe(n.placeholder);
    expect(all.filter((n) => n.getAttribute("aria-required") === "true")).toHaveLength(7);
    expect(inputs("기타")[0].hasAttribute("aria-required")).toBe(false);
    // a one-field section also reads its hint
    expect(described(inputs("GitHub 아이디")[0]).map((n) => n.className)).toEqual(["qhint", "qhint gh-check", "qerr"]);

    const groups = [...document.querySelectorAll('#af [role="group"], #af [role="radiogroup"]')];
    expect(groups.map((g) => [g.getAttribute("role"), accessibleName(g)])).toEqual([
      ["radiogroup", "학년"], ["group", "소속 필수"], ["group", "일정 필수"],
    ]);
    expect(groups[0].getAttribute("aria-required")).toBe("true");
    // every choice keeps its own label
    for (const n of document.querySelectorAll('#af input[type="radio"], #af input[type="checkbox"]')) {
      expect(accessibleName(n)).toBe(n.value);
    }
    expect($("#af-msg").getAttribute("role")).toBe("alert");
  });

  it("lets the submit button say what is missing and writes the reason under each field", async () => {
    await open();
    $("#af-auth [data-demo]").click();
    answer("연락처", "12");
    // a malformed value is explained as it is typed
    const phone = inputs("연락처")[0];
    expect(phone.getAttribute("aria-invalid")).toBe("true");
    expect(described(phone).at(-1).textContent).toBe("전화번호 형식을 확인해 주세요");
    expect(described(phone).at(-1).hidden).toBe(false);
    // an empty required field is not called out before the person tries to submit
    const name = inputs("성함")[0];
    expect(name.hasAttribute("aria-invalid")).toBe(false);
    expect(described(name).at(-1).hidden).toBe(true);

    $("#af-go").click();
    expect($("#af-msg").textContent).toBe("01 기본 정보 — 항목을 채워 주세요. 채우지 않은 항목이 6개 더 있습니다.");
    expect($("#af-msg").classList.contains("on")).toBe(true);
    expect(document.activeElement).toBe(name);
    expect(fields()[0].classList.contains("pin")).toBe(true);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(described(name).at(-1).textContent).toBe("꼭 채워야 하는 항목입니다");
    expect(fields().map((f) => f.classList.contains("bad"))).toEqual([true, true, true, true, true, true, true, false]);
    // a choice group says it too
    const year = $('[role="radiogroup"]');
    expect(year.getAttribute("aria-invalid")).toBe("true");
    expect(described(year).at(-1).textContent).toBe("꼭 채워야 하는 항목입니다");

    // fixing a field clears its reason; the section stays marked until it is complete
    answer("성함", "홍길동");
    expect(name.hasAttribute("aria-invalid")).toBe(false);
    expect(described(name).at(-1).hidden).toBe(true);
    expect(fields()[0].classList.contains("bad")).toBe(true);
    answer("GitHub 아이디", "octocat");
    expect(fields()[1].classList.contains("bad")).toBe(false);
  });

  it("says on every screen that the demo sends nothing", async () => {
    await open();
    const band = $("#demo-band");
    expect(band.hidden).toBe(false);
    expect(band.textContent).toBe("데모 로그인과 제출은 흉내만 내고 입력한 내용은 아무 데도 보내지 않습니다. 날짜와 상관없이 열려 있습니다.");
    expect(band.closest("header")).toBe($("#top-bar"));
    expect($("#head-sub").textContent).toBe("My Hackathon 참가 신청서입니다. 구글 계정으로 로그인한 뒤 작성합니다.");
    expect($("#af-auth").textContent).toBe("데모 계정으로 시작하기");
    expect(document.body.textContent).not.toContain("미리보기");

    $("#af-auth [data-demo]").click();
    fillAll();
    vi.spyOn(console, "log").mockImplementation(() => {});
    $("#af-go").click();
    await new Promise((r) => setTimeout(r, 750));
    expect($("#af-done h3").textContent).toBe("데모 제출 완료");
    expect($("#af-done").textContent).toContain("아무 데도 보내지 않았습니다");

    await open({ url: "/?gate=after" });
    expect($("#demo-band").textContent).not.toContain("날짜와 상관없이");
    expect($("#af-gate .gatedev").textContent).toContain("?gate=after로 닫힌 모습");
  });

  it("checks GitHub ids, phone numbers and lengths like the shared vectors", async () => {
    await open();
    $("#af-auth [data-demo]").click();
    for (const { input, login } of VECTORS.github) expect(window.SHO.githubLogin(input), input).toBe(login);

    const phone = inputs("연락처")[0];
    for (const { input, ok } of VECTORS.phone) {
      answer("연락처", input);
      expect(phone.hasAttribute("aria-invalid"), input).toBe(!ok);
    }

    // fields without their own max get the shared defaults
    const fields = window.SHO_DEMO_FORM.sections.flatMap((s) => s.fields).filter((f) => f.type !== "single" && f.type !== "multi");
    for (const f of fields.filter((f) => f.key !== "학번")) expect(f.max, f.key).toBe(VECTORS.maxLength.defaults[f.type]);
    const sample = { text: "성함", textarea: "기타" };
    for (const { type, length, ok } of VECTORS.maxLength.cases) {
      const key = sample[type];
      answer(key, "가".repeat(length));
      expect(inputs(key)[0].hasAttribute("aria-invalid"), `${type} ${length}`).toBe(!ok);
    }
  });

  it("shows the closed panel instead of the form, without a sign-in button", async () => {
    await open({ url: "/?gate=closed" });
    expect($("#af").hidden).toBe(true);
    expect($("#af-gate").hidden).toBe(false);
    expect($("#af-gate").textContent).toContain("모집 기간에 열립니다");
    expect($("#nav-apply").textContent).toBe("10.07 오픈");
    expect($("#nav-apply").hasAttribute("href")).toBe(false);
    expect($("#top-auth").textContent).toBe("");

    await open({ url: "/?gate=after" });
    expect($("#af-gate").textContent).toContain("모집이 마감되었습니다");
    expect($("#nav-apply").textContent).toBe("모집 마감");
  });

  it("never turns config or server text into HTML or script links", async () => {
    await open({
      config: (c) => {
        c.BRAND.name = '<img src=x onerror="window.pwned=1">';
        c.STEPS.items[0].text = "**굵게** [나쁜 링크](javascript:window.pwned=2) [좋은 링크](https://example.com) <b>x</b>";
      },
      demo: (f) => {
        f.sections[0].hint = "<script>window.pwned=3</script> https://example.com/a?b=1&c=2";
        f.sections[2].fields[0].options[0] = '<img src=x onerror="window.pwned=4">';
      },
    });
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("#af script")).toBeNull();
    expect($("#brand b").textContent).toContain("<img");
    const links = [...document.querySelectorAll("#steps .slot a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([null, "https://example.com"]);
    expect($("#steps .slot strong").textContent).toBe("굵게");
    expect($("#steps .slot p").textContent).toContain("<b>x</b>");
    expect($('#af .qhint a[href^="https://example.com/a?b=1&c=2"]')).toBeTruthy();
    expect(window.pwned).toBeUndefined();
  });

  it("uses the same questions as Config.gs", () => {
    window.eval(read("demo-form.js"));
    const server = loadBackend().get({ form: "1" });
    expect(window.SHO_DEMO_FORM.sections).toEqual(server.sections);
    expect(window.SHO_DEMO_FORM.event).toEqual(server.event);
  });
});

describe("site against a live backend", () => {
  const ENDPOINT = "https://script.example/macros/s/x/exec";
  // Fake Google ID token for testing the site's sign-in flow: built at runtime with a dummy signature, not a real
  // credential. Do not replace it with a real token.
  const jwt = (claims) => ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");

  function fakeGoogle() {
    const g = { callback: null };
    g.accounts = { id: {
      initialize: (o) => { g.callback = o.callback; },
      renderButton: (el) => { el.textContent = "Google 로그인"; },
      disableAutoSelect: () => {},
    } };
    return g;
  }

  /** fetch that answers GET ?form=1 from demo-form.js and POSTs with `reply(body)`. */
  function fakeServer(reply) {
    const posts = [];
    const fetch = vi.fn(async (url, init) => {
      if (!init || !init.method) {
        expect(url).toBe(ENDPOINT + "?form=1");
        const form = JSON.parse(JSON.stringify(window.SHO_DEMO_FORM));
        form.gate = { state: "open", openAt: "2026-10-07T08:00:00+09:00", closeAt: "2026-10-31T23:59:59+09:00" };
        return { ok: true, json: async () => form };
      }
      const req = JSON.parse(init.body);
      posts.push(req);
      expect(init.headers["Content-Type"]).toMatch(/^text\/plain/);
      const res = reply(req, posts.length);
      return { ok: true, status: 200, text: async () => JSON.stringify(res) };
    });
    window.fetch = globalThis.fetch = fetch;
    return posts;
  }

  async function signIn(google) {
    await vi.waitFor(() => expect(google.callback).toBeTypeOf("function"));
    google.callback({ credential: jwt({ email: "a@x.example", name: "홍길동", sub: "111", exp: Math.floor(Date.now() / 1000) + 3600 }) });
    await tick();
  }

  it("asks for earlier answers, shows server-side field errors, then submits once with a nonce", async () => {
    const posts = fakeServer((req, n) => {
      if (req.action === "me") return { ok: true, found: false };
      if (n === 2) return { ok: false, error: "INVALID", fields: [{ key: "GitHub 아이디", reason: "not_a_github_username" }] };
      return { ok: true, updated: false };
    });
    const google = fakeGoogle();
    await open({ config: (c) => { c.CLIENT_ID = "cid.apps.googleusercontent.com"; c.ENDPOINT = ENDPOINT; }, google });
    expect($("#af-auth").textContent).toBe("Google 로그인");

    await signIn(google);
    await vi.waitFor(() => expect(posts.map((p) => p.action)).toEqual(["me"]));
    expect(posts[0].idToken).toMatch(/^e30\./);

    fillAll("@octocat");
    $("#af-go").click();
    await vi.waitFor(() => expect($("#af-msg").textContent).toContain("GitHub 아이디 형식이 아닙니다"));
    expect(fields()[1].classList.contains("bad")).toBe(true);
    // the server's reason sits under the field it rejected, with focus there
    const gh = inputs("GitHub 아이디")[0];
    expect(document.activeElement).toBe(gh);
    expect(gh.getAttribute("aria-invalid")).toBe("true");
    expect(described(gh).at(-1).textContent).toBe("GitHub 아이디 형식이 아닙니다");
    // in a live deployment there is no demo band
    expect($("#demo-band").hidden).toBe(true);
    expect(posts[1]).toMatchObject({ action: "submit", answers: { "GitHub 아이디": "octocat", "소속": ["동아리 A", "동아리 B"] } });
    expect(posts[1].nonce).toBeTruthy();

    $("#af-go").click();
    await vi.waitFor(() => expect($("#af-done").classList.contains("on")).toBe(true));
    expect($("#af-done h3").textContent).toBe("신청이 접수되었습니다");
    expect(posts[2].nonce).not.toBe(posts[1].nonce);
  });

  it("asks to try again in a minute when the server answers BUSY", async () => {
    let busy = true;
    const posts = fakeServer((req) => (busy ? { ok: false, error: "BUSY" } : req.action === "me" ? { ok: true, found: false } : { ok: true, updated: false }));
    const google = fakeGoogle();
    await open({ config: (c) => { c.CLIENT_ID = "cid"; c.ENDPOINT = ENDPOINT; }, google });
    await signIn(google);
    await vi.waitFor(() => expect($("#af-msg").textContent).toBe("지금 로그인 확인 요청이 많아 기존 신청 내역을 불러오지 못했습니다. 1분쯤 뒤에 새로 고쳐 주세요."));
    expect($("#af").classList.contains("locked")).toBe(false);

    fillAll();
    $("#af-go").click();
    await vi.waitFor(() => expect($("#af-msg").textContent).toBe("지금 로그인 확인 요청이 많아 접수하지 못했습니다. 1분쯤 뒤에 다시 눌러 주세요."));
    expect($("#af-go").textContent).toBe("다시 제출");
    expect($("#af-go").disabled).toBe(false);
    expect($("#af-msg").textContent).not.toContain("(BUSY)");

    busy = false;
    $("#af-go").click();
    await vi.waitFor(() => expect($("#af-done").classList.contains("on")).toBe(true));
    expect(posts.map((p) => p.action)).toEqual(["me", "submit", "submit"]);
  });

  it("opens an earlier application read-only, with an edit button", async () => {
    fakeServer((req) => req.action === "me"
      ? { ok: true, found: true, answers: { "제출시각": "2026-10-08T01:02:03.000Z", "이메일": "a@x.example", "성함": "홍길동", "GitHub 아이디": "octocat", "소속": ["동아리 B"], "학년": "2학년" } }
      : { ok: true });
    const google = fakeGoogle();
    await open({ config: (c) => { c.CLIENT_ID = "cid"; c.ENDPOINT = ENDPOINT; }, google });
    await signIn(google);
    await vi.waitFor(() => expect($("#af-state").hidden).toBe(false));
    expect($("#af-state").textContent).toContain("접수되었습니다");
    expect(inputs("성함")[0].value).toBe("홍길동");
    expect(inputs("성함")[0].disabled).toBe(true);
    expect(inputs("소속").find((n) => n.value === "동아리 B").checked).toBe(true);
    expect($("#af-edit").hidden).toBe(false);

    $("#af-edit").click();
    expect(inputs("성함")[0].disabled).toBe(false);
    expect($("#af-go").textContent).toBe("수정 내용 저장");
  });

  it("says so when the questions cannot be loaded", async () => {
    window.fetch = globalThis.fetch = vi.fn(async () => { throw new Error("offline"); });
    window.history.replaceState(null, "", "/");
    document.body.innerHTML = body;
    delete window.SHO;
    window.eval(read("config.js"));
    window.SHO_CONFIG.CLIENT_ID = "cid";
    window.SHO_CONFIG.ENDPOINT = ENDPOINT;
    window.eval(read("demo-form.js"));
    window.eval(read("assets/app.js"));
    await window.SHO.ready();
    expect($("#af").textContent).toContain("신청서를 불러오지 못했습니다");
  });
});
