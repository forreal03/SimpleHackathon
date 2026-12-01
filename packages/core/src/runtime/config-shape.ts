// readConfigShape (design doc 11.2): the backend checks the shape of the _config tab before it caches it, so a
// hand-edited or half-written tab fails loudly instead of deciding applications on bad data.
import { EngineError } from "./errors.js";
import { ENGINE_MESSAGES } from "./messages.js";
import type { ConfigTab } from "./types.js";
import { fmt, hasOwn } from "./util.js";

const FIELD_TYPES = ["text", "tel", "textarea", "single", "multi", "github", "number", "date"];

const kind = (v: unknown): string => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);

/** The tab when every part the rules bundle and the backend read has the right JSON type; E_CONFIG otherwise. */
export function readConfigShape(json: unknown): ConfigTab {
  const bad = (path: string): never => {
    throw new EngineError("E_CONFIG", [path, fmt(ENGINE_MESSAGES.CONFIG_SHAPE, { path })]);
  };
  const need = (v: unknown, type: string, path: string): Record<string, unknown> => (kind(v) === type ? (v as Record<string, unknown>) : bad(path));
  const tab = need(json, "object", "(전체)");
  if (tab.kind !== "config" || tab.schema !== 2) bad("kind");
  if (kind(need(tab.kit, "object", "kit").version) !== "string") bad("kit.version");
  if (!(typeof tab.revision === "number" && tab.revision >= 1 && Math.floor(tab.revision) === tab.revision)) bad("revision");
  for (const k of ["config_hash", "public_hash"]) if (!/^[0-9a-f]{16}$/.test(String(tab[k]))) bad(k);
  const config = need(tab.config, "object", "config");
  if (kind(need(config.event, "object", "config.event").id) !== "string") bad("config.event.id");
  for (const k of ["site", "schedule", "tracks", "modules", "addons"]) need(config[k], "object", `config.${k}`);
  const intake = need(config.intake, "object", "config.intake");
  need(intake.identity, "object", "config.intake.identity");
  need(intake.eligibility, "array", "config.intake.eligibility");
  (need(intake.consents, "array", "config.intake.consents") as unknown as unknown[]).forEach((c, i) => {
    const o = need(c, "object", `config.intake.consents[${i}]`);
    if (kind(o.key) !== "string" || kind(o.version) !== "string") bad(`config.intake.consents[${i}]`);
  });
  (need(intake.fields, "array", "config.intake.fields") as unknown as unknown[]).forEach((f, i) => {
    const o = need(f, "object", `config.intake.fields[${i}]`);
    if (kind(o.key) !== "string" || FIELD_TYPES.indexOf(String(o.type)) < 0) bad(`config.intake.fields[${i}]`);
    if (hasOwn(o, "options") && kind(o.options) !== "array") bad(`config.intake.fields[${i}].options`);
  });
  return json as ConfigTab;
}
