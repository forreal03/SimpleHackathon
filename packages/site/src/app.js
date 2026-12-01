import { node, safeUrl } from "./ui.js";

export async function start() {
  const { page, root: base, endpoint, demo } = document.body.dataset;
  const root = new URL(base, location.href);
  const language = new URL(location.href).searchParams.get("lang");
  const lang = ["ko", "en"].includes(language) ? language : document.documentElement.lang;
  document.documentElement.lang = lang;
  const main = document.querySelector("main");
  const get = async url => {
    const response = await fetch(url, { cache: "no-cache" });
    if (!response.ok) throw Error();
    return response.json();
  };
  let t;
  try {
    const strings = await get(new URL("i18n/" + lang + ".json", import.meta.url));
    let overrides;
    let defaultLang = document.documentElement.lang;
    t = (key, params = {}) => {
      const value = Object.hasOwn(overrides ?? {}, key) ? overrides[key] : null;
      const localized = typeof value === "string" ? value : value?.[lang] ?? value?.[defaultLang] ?? value?.ko ?? value?.en;
      return (localized ?? strings[key] ?? strings["error.generic"]).replace(/\{(\w+)\}/g, (_, name) => params[name] ?? "");
    };
    document.querySelector(".skip").textContent = t("nav.skip");
    const url = name => new URL((name === "home" ? "" : name + "/") + "?lang=" + lang, root).href;
    const paths = ["home", "rules", "notices", "me"];
    const header = document.querySelector("#header");
    header.replaceChildren(node("div", { class: "bar" },
      node("a", { class: "brand", href: url("home") }, header.textContent.trim()),
      node("nav", { "aria-label": t("nav.label") }, paths.map(name =>
        node("a", { href: url(name), "aria-current": name === page ? "page" : null }, t("nav." + name))))));
    document.querySelector("footer").replaceChildren(node("div", { class: "bar" },
      node("a", { href: url("rules") }, t("policy.privacy")),
      node("a", { href: "?lang=" + (lang === "ko" ? "en" : "ko"), lang: lang === "ko" ? "en" : "ko" },
        t("nav.language"))));
    const event = await get(new URL("event.json", root));
    overrides = event.site.strings;
    defaultLang = event.site.languages?.[0] ?? defaultLang;
    const brand = header.querySelector(".brand");
    const logo = event.site.theme?.logo ?? event.site.logo;
    if (logo && (safeUrl(logo) || /^data:image\//.test(logo) || /^[\w./-]+$/.test(logo))) {
      brand.prepend(node("img", { src: new URL(logo, root).href, alt: "" }));
    }
    if (demo !== undefined) header.append(node("p", { class: "demo" }, t("demo.banner")));
    const ctx = { page, root, endpoint, demo: demo !== undefined, t, lang, url, event, main };
    const renderers = {
      home: async () => (await import("./home.js")).renderHome(ctx),
      rules: async () => (await import("./rules-page.js")).renderRules(ctx),
      notices: async () => (await import("./notices.js")).renderNotices(ctx),
    };
    if (Object.hasOwn(renderers, page)) main.replaceChildren(...(await renderers[page]()).flat(Infinity).filter(Boolean));
    else if (page === "apply" || page === "me") await (await import("./me.js")).participant(ctx);
  } catch {
    const fallback = document.body.dataset.retry;
    main.append(node("p", { role: "alert" }, t?.("error.connection")),
      node("button", { onclick: () => location.reload() }, t?.("error.retry") ?? fallback));
  }
}

if (typeof document !== "undefined") start();
