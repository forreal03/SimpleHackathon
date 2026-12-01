export function node(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
    else element.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child != null && child !== false) element.append(child instanceof Node ? child : String(child));
  }
  return element;
}

export function safeUrl(value) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export function section(title, content, id) {
  return content.length ? node("section", { id }, node("h2", {}, title), content) : null;
}

export function list(items) {
  return items.length ? node("ul", {}, items.map(item => node("li", {}, item))) : null;
}

export function faq(site) {
  return (site.faq ?? []).map(({ q, a }) => node("details", {}, node("summary", {}, q), node("p", {}, a)));
}

export function dateLabel(ctx, date) {
  const at = new Date(date);
  if (!Number.isFinite(+at)) return "";
  const options = { dateStyle: "medium", timeStyle: "short" };
  const viewer = new Intl.DateTimeFormat(ctx.lang, options);
  const local = viewer.format(at);
  const timeZone = ctx.event.event.timezone || "UTC";
  const event = new Intl.DateTimeFormat(ctx.lang, { ...options, timeZone });
  if (viewer.resolvedOptions().timeZone === event.resolvedOptions().timeZone) return local;
  return ctx.t("time.both", { local, event: event.format(at) + " " + timeZone });
}

export function recruitText(ctx, now = Date.now()) {
  const { event, t } = ctx;
  const { open, close } = SHK.trackWindows(event, null).recruit;
  const phase = !event.modules.apply ? "closed" : SHK.recruitState(event, now);
  if (phase === "before") return t("now.before_recruit", { date: dateLabel(ctx, open) });
  if (phase === "closed") return t("now.closed");
  if (!close) return t("now.open");
  const minutes = Math.max(0, Math.ceil((SHK.isoToMs(close) - now) / 60000));
  const [unit, n] = minutes >= 1440 ? ["days", Math.floor(minutes / 1440)]
    : minutes >= 60 ? ["hours", Math.floor(minutes / 60)] : ["minutes", minutes];
  return t("now.recruiting", { left: t("time.left." + unit, { n }) });
}

export function action(label, href) {
  return node("a", { href, class: "primary" }, label);
}

export function focusTitle(main) {
  const title = main.querySelector("h1");
  title?.setAttribute("tabindex", "-1");
  title?.focus();
}
