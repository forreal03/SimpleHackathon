const pages = { home: "", rules: "rules/", notices: "notices/", apply: "apply/", me: "me/" };
const escape = value => String(value ?? "").replace(/[&<>"']/g, ch => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[ch]);

export function createShells({ event, strings, baseUrl, endpoint = "", demo = false, kitVersion = event.kit.version }) {
  const version = encodeURIComponent(kitVersion);
  const locale = event.site.languages?.[0] ?? (event.event.locale?.split("-")[0] === "en" ? "en" : "ko");
  const name = event.site.title || event.event.name;
  const description = event.site.tagline || name;
  const font = demo || event.site.theme?.font === "system" ? "system" : "web";
  const configuredAccent = event.site.theme?.accent ?? event.site.accent;
  const accent = /^#[\da-f]{3}(?:[\da-f]{3})?$/i.test(configuredAccent) ? configuredAccent : "";
  return Object.fromEntries(Object.entries(pages).map(([page, path]) => {
    const prefix = path ? "../" : "./";
    const kit = prefix + "kit/" + version + "/";
    const label = strings[locale][page === "apply" ? "apply.title" : "nav." + page];
    const title = page === "home" ? name : label + " · " + name;
    const relative = baseUrl ? new URL(path, baseUrl).href : "./";
    const languages = ["ko", "en"].map(lang =>
      `<link rel="alternate" hreflang="${lang}" href="${escape(relative)}?lang=${lang}">`).join("\n");
    return [path + "index.html", `<!doctype html>
<html lang="${locale}" data-font="${font}"${accent ? ` style="--accent: ${accent}"` : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<meta name="description" content="${escape(description)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(description)}">
${baseUrl ? `<meta property="og:url" content="${escape(relative)}">` : ""}
${languages}
${font === "web" ? '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Gothic+A1:wght@400;600;700;800&display=swap">' : ""}
<link rel="stylesheet" href="${kit}assets/tokens.css">
<link rel="stylesheet" href="${kit}theme.css">
<script defer src="${kit}rules.min.js"></script>
<script type="module" src="${kit}app.js"></script>
</head>
<body data-page="${page}" data-root="${prefix}" data-retry="${escape(strings[locale]["error.retry"])}" data-endpoint="${escape(demo ? "" : endpoint)}"${demo ? ' data-demo=""' : ""}>
<a class="skip" href="#main">${escape(strings[locale]["nav.skip"])}</a>
<header id="header"><a href="${prefix}">${escape(name)}</a></header>
<main id="main" tabindex="-1"><h1>${escape(page === "home" ? name : label)}</h1>
<noscript><p>${escape(strings[locale]["error.javascript"])}</p></noscript></main>
<footer id="footer"></footer>
</body>
</html>
`];
  }));
}
