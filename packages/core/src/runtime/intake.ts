// Applicant checks (design doc 7.8–7.10): eligibility rules, the text format presets and the whole application.
// Formats are checked character by character, never with a regular expression built from config. The backend runs
// validateApplication as the authority and the site runs the same function for a preview.
import { evaluateCondition } from "./conditions.js";
import { EngineError } from "./errors.js";
import { ENGINE_MESSAGES } from "./messages.js";
import type { Answer, ApplicationCheck, ApplicationInput, EligibilityResult, EligibilityRule, FieldError, FieldErrorCode, FormatPreset, IntakeField, Person, PublicIntake } from "./types.js";
import { daysInMonth, hasOwn } from "./util.js";

export const FORMAT_PRESETS: readonly FormatPreset[] = ["digits", "alnum", "email", "url", "github_login"];

/** Longest answer in code points by question type; a question's `max` may only lower it (V11). */
export const FIELD_MAX_LENGTH: Readonly<Record<string, number>> = { text: 200, textarea: 4000, tel: 20, github: 39 };

/**
 * Consents every application carries before the configured ones (design doc 7.9, D48, SPEC 15.1): "I am 14 or
 * older" can not be switched off while the guardian_consent add-on does not exist. Its words are in the site's
 * string tables (apply.age_14_plus).
 */
export const BUILTIN_CONSENTS: readonly { key: string; version: string }[] = [{ key: "age_14_plus", version: "1" }];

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

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** Label-boundary suffix match, like the condition operator domain_in: cs.example.ac.kr is in example.ac.kr. */
const inDomain = (domain: string, list: readonly string[]): boolean => list.some((d) => domain === d.toLowerCase() || domain.slice(-d.length - 1) === "." + d.toLowerCase());
/** U+0000–U+001F or U+007F; a textarea may hold line breaks and tabs. */
function hasControl(text: string, multiline: boolean): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c < 32 || c === 127) && !(multiline && (c === 10 || c === 9))) return true;
  }
  return false;
}

/** Checks an application against `intake` (design doc 7.10): identity, every question in order, consents, eligibility. */
export function validateApplication(intake: PublicIntake, input: ApplicationInput): ApplicationCheck {
  const fields = intake.fields || [];
  const consents = BUILTIN_CONSENTS.concat(intake.consents || []);
  const { answers, accepted } = input;
  if (!isPlain(answers) || !isPlain(accepted) || Object.keys(answers).length > fields.length + 20 || Object.keys(accepted).length > consents.length + 20) {
    throw new EngineError("E_INPUT", ["answers", ENGINE_MESSAGES.APPLICATION_INPUT]);
  }
  const errors: FieldError[] = [];
  const add = (key: string, code: FieldErrorCode, params: Record<string, string | number> = {}): void => void errors.push({ key, code, params });
  const email = String(input.identity.email || "").toLowerCase();
  const hd = input.identity.hosted_domain ? String(input.identity.hosted_domain).toLowerCase() : null;
  const domains = (intake.identity && intake.identity.email_domains) || [];
  const hosted = (intake.identity && intake.identity.hosted_domains) || [];
  if (email.length > 254 || (domains.length > 0 && !inDomain(email.slice(email.lastIndexOf("@") + 1), domains))) add("email", "IDENTITY_DOMAIN", { domains: domains.join(", ") });
  if (hosted.length > 0 && (hd === null || hd.length > 253 || !hosted.some((h) => h.toLowerCase() === hd))) add("hosted_domain", "IDENTITY_HOSTED_DOMAIN", { domains: hosted.join(", ") });

  const values: Record<string, Answer> = Object.create(null);
  for (const field of fields) {
    const raw = hasOwn(answers, field.key) ? answers[field.key] : undefined;
    const result = raw === undefined || raw === null ? null : cleanAnswer(field, raw);
    if (result && "code" in result) add(field.key, result.code, result.params);
    else if (result) values[field.key] = result.value;
    else if (field.required) add(field.key, "REQUIRED");
  }
  const dropped = Object.keys(answers).filter((k) => !fields.some((f) => f.key === k)).length;
  for (const c of consents) if (!hasOwn(accepted, c.key) || accepted[c.key] !== c.version) add(c.key, "CONSENT");

  const result = checkApplicantEligibility(intake.eligibility || [], { email, hosted_domain: hd, answers: values } as Person);
  const overridden = !!input.eligibility_override;
  return { ok: errors.length === 0 && (result.ok || overridden), values, dropped, errors, eligibility: { ok: result.ok, overridden, messages: result.messages, failed: result.failed } };
}

type Cleaned = { value: Answer } | { code: FieldErrorCode; params: Record<string, string | number> } | null;

/** One answer: type, raw length guard, clean-up, then length, format and options (design doc 7.10 step 2). null = no answer. */
function cleanAnswer(field: IntakeField, raw: unknown): Cleaned {
  const type = field.type;
  const fail = (code: FieldErrorCode, params: Record<string, string | number> = {}): Cleaned => ({ code, params });
  if (type === "number") {
    const n = typeof raw === "number" ? raw : typeof raw === "string" && /^-?\d{1,10}(\.\d{1,6})?$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
    return Number.isFinite(n) && Math.abs(n) <= 1e9 ? { value: n } : fail("TYPE");
  }
  if (type === "multi") {
    if (!Array.isArray(raw) || raw.some((v) => typeof v !== "string")) return fail("TYPE");
    const options = field.options || [];
    const picked = raw as string[];
    if (picked.length > options.length || picked.some((v, i) => options.indexOf(v) < 0 || picked.indexOf(v) !== i)) return fail("OPTION");
    if (picked.length > 1 && picked.some((v) => (field.solo || []).indexOf(v) >= 0)) return fail("SOLO");
    return picked.length === 0 ? null : { value: options.filter((o) => picked.indexOf(o) >= 0) };
  }
  if (typeof raw !== "string") return fail("TYPE");
  const max = Math.min(field.max || Infinity, FIELD_MAX_LENGTH[type] || 200);
  if (raw.length > 2 * (FIELD_MAX_LENGTH[type] || 200)) return fail("LENGTH", { max });
  const text = (type === "textarea" ? raw.replace(/\r\n?/g, "\n") : raw).trim();
  if (text === "") return null;
  if (Array.from(text).length > max) return fail("LENGTH", { max });
  if (hasControl(text, type === "textarea")) return fail("FORMAT");
  if (type === "single") return (field.options || []).indexOf(text) >= 0 ? { value: text } : fail("OPTION");
  if (type === "date") {
    const [y, m, d] = text.split("-").map(Number) as [number, number, number];
    return /^\d{4}-\d{2}-\d{2}$/.test(text) && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m) ? { value: text } : fail("FORMAT");
  }
  if (type === "tel") return /^[0-9 +()-]+$/.test(text) && text.replace(/\D/g, "").length >= 7 ? { value: text } : fail("FORMAT");
  const preset = type === "github" ? "github_login" : field.format;
  return preset && !checkFormat(preset, text) ? fail("FORMAT", { format: preset }) : { value: text };
}
