import { faq, list, node, safeUrl, section } from "./ui.js";

export function renderRules({ event: { site, privacy }, t }) {
  const policy = (key, body) => {
    const href = safeUrl(site.policy_links?.[key]);
    return section(t("policy." + key), href ? [node("a", { href }, t("policy.open"))] : body, key);
  };
  const prose = value => value ? [node("p", { class: "prose" }, value)] : [];
  const row = (key, value) => value == null || value === "" ? null
    : [node("dt", {}, t("privacy." + key)), node("dd", {}, value)];
  return [node("h1", {}, t("nav.rules")), policy("terms", prose(site.rules)),
    section(t("home.faq"), faq(site)), policy("code_of_conduct", prose(site.code_of_conduct)),
    policy("privacy", [node("dl", { class: "facts" },
      row("purpose", privacy.purpose), row("items", list(privacy.items ?? [])),
      row("retention", privacy.retention?.days_after_event == null ? null
        : t("privacy.days", { n: privacy.retention.days_after_event })),
      row("winners", privacy.retention?.winners_days == null ? null
        : t("privacy.days", { n: privacy.retention.winners_days })),
      row("refusal", privacy.refusal), row("consignment", privacy.consignment), row("contact", privacy.contact))])];
}
