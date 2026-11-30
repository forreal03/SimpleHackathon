// Applicant checks (design doc 7.8, 7.9): eligibility rules and the text format presets. Formats are
// checked character by character, never with a regular expression built from config.
import { evaluateCondition } from "./conditions.js";
import { EngineError } from "./errors.js";
import { ENGINE_MESSAGES } from "./messages.js";
import type { EligibilityResult, EligibilityRule, FormatPreset, Person } from "./types.js";

export const FORMAT_PRESETS: readonly FormatPreset[] = ["digits", "alnum", "email", "url", "github_login"];

/** Every rule must hold; the messages of the failed ones come back in rule order with their indexes. */
export function checkApplicantEligibility<M>(rules: readonly EligibilityRule<M>[], person: Person): EligibilityResult<M> {
  const failed: number[] = [];
  rules.forEach((rule, i) => {
    if (!evaluateCondition(rule.when, person).ok) failed.push(i);
  });
  return { ok: failed.length === 0, messages: failed.map((i) => rules[i]!.message), failed };
}

/** Whether `value` has the format of a preset (design doc 7.8). */
export function checkFormat(preset: FormatPreset, value: string): boolean {
  if (preset === "digits") return value.length > 0 && every(value, isDigit);
  if (preset === "alnum") return value.length > 0 && every(value, isAlnum);
  if (preset === "github_login") return value.length <= 39 && isLabel(value) && value.indexOf("--") < 0;
  if (preset === "email") return isEmail(value);
  if (preset === "url") return isUrl(value);
  throw new EngineError("E_INPUT", ["format", ENGINE_MESSAGES.FORMAT_PRESET]);
}

const isDigit = (c: string): boolean => c >= "0" && c <= "9";
const isAlpha = (c: string): boolean => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");
const isAlnum = (c: string): boolean => isDigit(c) || isAlpha(c);

function every(text: string, ok: (c: string) => boolean): boolean {
  for (let i = 0; i < text.length; i++) if (!ok(text[i]!)) return false;
  return true;
}

/** A DNS label: 1–63 of [A-Za-z0-9-], not starting or ending with "-". */
function isLabel(text: string): boolean {
  return text.length >= 1 && text.length <= 63 && every(text, (c) => isAlnum(c) || c === "-") && text[0] !== "-" && text[text.length - 1] !== "-";
}

function isEmail(value: string): boolean {
  const parts = value.split("@");
  if (value.length > 254 || parts.length !== 2) return false;
  const [local, domain] = parts as [string, string];
  const labels = domain.split(".");
  const tld = labels[labels.length - 1]!;
  const localOk = local.length >= 1 && local.length <= 64 && every(local, (c) => isAlnum(c) || "._%+-".indexOf(c) >= 0) && local[0] !== "." && local[local.length - 1] !== "." && local.indexOf("..") < 0;
  return localOk && labels.length >= 2 && labels.every(isLabel) && tld.length >= 2 && every(tld, isAlpha);
}

/** http(s)://host[:port] then nothing, or "/", "?" or "#" and printable ASCII without spaces. */
function isUrl(value: string): boolean {
  const start = value.slice(0, 8) === "https://" ? 8 : value.slice(0, 7) === "http://" ? 7 : 0;
  if (start === 0 || value.length > 2048) return false;
  let end = start;
  while (end < value.length && "/?#".indexOf(value[end]!) < 0) end++;
  const [host, port, extra] = value.slice(start, end).split(":") as [string, string?, string?];
  const portOk = port === undefined || (port.length >= 1 && port.length <= 5 && every(port, isDigit));
  return extra === undefined && portOk && host.split(".").every(isLabel) && every(value.slice(end), (c) => c > " " && c <= "~");
}
