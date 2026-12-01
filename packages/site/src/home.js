import { action, dateLabel, faq, list, node, recruitText, safeUrl, section } from "./ui.js";

export function primaryFor(phase, applied) {
  return applied ? "cta.view_application" : phase === "open" ? "cta.apply" : null;
}

export function renderHome(ctx) {
  const { event: data, t, url } = ctx;
  const { event, site, schedule, tracks, divisions, scoring } = data;
  const hero = node("section", { class: "hero" },
    node("h1", {}, site.title || event.name),
    site.tagline && node("p", { class: "lead" }, site.tagline),
    schedule.main?.start && node("p", { class: "dim" }, dateLabel(ctx, schedule.main.start)),
    node("p", { class: "dim" }, event.venue || t("home.online")),
    node("div", { class: "hero-actions" }));
  const image = site.theme?.hero;
  if (image && (safeUrl(image) || /^data:image\//.test(image) || /^[\w./-]+$/.test(image))) {
    hero.append(node("img", { src: new URL(image, ctx.root).href, alt: "", decoding: "async", loading: "lazy" }));
  }
  const band = node("p", { class: "now" });
  let phase;
  const refresh = () => {
    const current = data.modules.apply ? SHK.recruitState(data, Date.now()) : "closed";
    band.textContent = recruitText(ctx);
    if (phase === current) return;
    phase = current;
    const primary = primaryFor(phase, false);
    hero.querySelector(".hero-actions").replaceChildren(...(primary
      ? [action(t(primary), url("apply"))]
      : phase === "before" ? [node("a", { href: "#schedule" }, t("cta.schedule"))] : []));
  };
  refresh();
  const timer = setInterval(refresh, 15000);
  window.addEventListener("pagehide", () => clearInterval(timer), { once: true });

  const times = [
    [schedule.recruit?.open, t("schedule.open")],
    [schedule.recruit?.close, t("schedule.close")],
    ...(schedule.sessions ?? []).map(s => [s.at, s.title, s.place]),
    [schedule.main?.start, t("schedule.start")],
    [schedule.main?.submit_deadline, t("schedule.submit")],
    [schedule.main?.end, t("schedule.end")],
    [schedule.results_at, t("schedule.results")],
  ].filter(([at]) => at && at !== "off").sort(([a], [b]) => SHK.isoToMs(a) - SHK.isoToMs(b));
  const next = times.findIndex(([at]) => SHK.isoToMs(at) >= Date.now());
  const prizes = [
    ...Object.values(tracks).flatMap(track => {
      const groups = Array.isArray(track.prizes) ? [["", track.prizes]] : Object.entries(track.prizes ?? {});
      return groups.flatMap(([id, entries]) => entries.map(p => [[track.name, divisions[id]?.name].filter(Boolean).join(" · "), p]));
    }),
    ...(data.prizes ?? []).map(p => [p.name || tracks[p.scope?.track]?.name, p]),
  ];
  const criteria = entries => list(entries.map(c => [c.name, t("home.weight", { n: c.weight }),
    c.children?.length ? criteria(c.children) : null]));
  const rubric = data.stages?.length
    ? data.stages.map(stage => [stage.name && node("h3", {}, stage.name), criteria(stage.scoring.criteria)])
    : scoring?.criteria?.length ? [criteria(scoring.criteria)] : [];
  const blocks = {
    hero, now: band,
    about: site.about ? [node("p", { class: "prose" }, site.about)] : [],
    tracks: Object.values(tracks).map(track => node("article", { class: "card" }, node("h3", {}, track.name),
      track.description && node("p", {}, track.description),
      list((track.divisions ?? []).filter(id => divisions[id]).map(id =>
        [divisions[id].name, divisions[id].explain && node("p", { class: "dim" }, divisions[id].explain)])))),
    schedule: times.length ? [node("ol", { class: "timeline" }, times.map(([at, title, place], i) =>
      node("li", { "data-next": i === next ? "" : null }, node("strong", {}, title), place && node("span", {}, place),
        node("time", { datetime: at }, dateLabel(ctx, at)))))] : [],
    prizes: prizes.length ? [list(prizes.map(([name, p]) => {
      const award = t("home.prize", { name: name || t("home.prizes"), place: p.place, count: p.count ?? p.teams });
      if (p.amount == null) return award;
      return t("home.prize_with_amount", { award, amount: t("home.prize_currency", {
        amount: new Intl.NumberFormat(ctx.lang).format(p.amount),
      }) });
    })), node("p", { class: "dim" }, t("home.prizes_may_change"))] : [],
    judging: rubric,
    faq: faq(site),
    sponsors: (site.sponsors ?? []).map(({ name, url }) => node("p", {}, safeUrl(url) ? node("a", { href: safeUrl(url) }, name) : name)),
    contact: [list(event.organizers ?? []), site.contact?.email && node("p", {}, site.contact.email),
      ...[...(site.links ?? []), { label: t("home.contact"), url: site.contact?.url }]
        .filter(item => safeUrl(item.url)).map(item => node("p", {}, node("a", { href: safeUrl(item.url) }, item.label)))].filter(Boolean),
  };
  const settings = new Map((site.sections ?? []).map(item => [item.id, item]));
  const order = new Set([...settings.keys(), ...Object.keys(blocks)]);
  return [...order].filter(key => settings.get(key)?.visible !== false).map(key => {
    if (settings.get(key)?.coming_soon) return section(key === "hero" ? site.title || event.name : t("home." + key),
      [node("p", { class: "dim" }, t("home.coming_soon"))], key);
    return key === "hero" || key === "now" ? blocks[key] : section(t("home." + key), blocks[key], key);
  });
}
