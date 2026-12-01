import { dateLabel, node } from "./ui.js";

export async function renderNotices(ctx) {
  const { t, root } = ctx;
  const heading = node("h1", {}, t("nav.notices"));
  try {
    const response = await fetch(new URL("notices.json", root), { cache: "no-cache" });
    const data = response.status === 404 ? [] : await response.json();
    if (!response.ok && response.status !== 404) throw Error();
    const notices = Array.isArray(data) ? data : data.notices;
    return [heading, notices.length ? notices.map(item => node("article", { class: "card" },
      node("h2", {}, item.title),
      item.at && node("time", { datetime: item.at }, dateLabel(ctx, item.at)),
      node("p", { class: "prose" }, item.body))) : node("p", { class: "dim" }, t("notices.empty"))];
  } catch {
    return [heading, node("p", { role: "alert" }, t("error.connection")),
      node("button", { onclick: () => location.reload() }, t("error.retry"))];
  }
}
