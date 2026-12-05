// events/<id>/binding.json (SPEC 9.2): where the event's backend lives, none of it secret, and the operator key per
// event × operator in the keychain (SET-6). Written by backend_plan's steps and by setup_wizard action google.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { eventDir } from "../config/load.js";
import { UserError, writeAtomic } from "../lib/util.js";
import { readSecret, storeSecret } from "../setup/settings.js";

export interface Binding {
  provisioning_mode?: "tier1" | "tier0";
  web_app_url?: string;
  script_id?: string;
  sheet_id?: string;
  deployment_id?: string;
  /** Kit version and sha256 of the code set last pushed (backend_plan compares it with this kit's). */
  kit?: string;
  code_sha256?: string;
  scopes?: string[];
  versions?: { number: number; kit: string; code_sha256: string; at: string }[];
  deployed_version?: number;
  /** When the deployment last moved to another version: for about two minutes old and new answer in turn (SPEC 8.5). */
  deployed_at?: string;
  /** A deployment changed and its health has not been checked yet. */
  pending_health?: boolean;
  /** Local operator name -> the backend's operator id; the key itself is in the keychain. */
  operators?: Record<string, string>;
  connected_at?: string;
  /** The participant site (M3 J): its repository as org/name, the branch Pages serves and the Pages address. */
  site?: { repo: string; branch: string; url: string };
}

const file = (event: string) => path.join(eventDir(event), "binding.json");

export function readBinding(event: string): Binding | null {
  if (!existsSync(file(event))) return null;
  try {
    return JSON.parse(readFileSync(file(event), "utf8")) as Binding;
  } catch (e) {
    throw new UserError(`events/${event}/binding.json is not JSON (${(e as Error).message}). Fix or remove it.`);
  }
}

export function writeBinding(event: string, patch: Partial<Binding>): Binding {
  const next = { ...readBinding(event), ...patch };
  writeAtomic(file(event), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

const keyName = (event: string, operatorId: string) => `BACKEND_OPERATOR_KEY.${event}.${operatorId}`;

export function storeOperatorKey(event: string, localOperator: string, operatorId: string, key: string) {
  const where = storeSecret(keyName(event, operatorId), key);
  writeBinding(event, { operators: { ...readBinding(event)?.operators, [localOperator]: operatorId }, connected_at: new Date().toISOString() });
  return where;
}

/** This operator's backend id and key, or null when the connection code has not been exchanged on this PC. */
export function operatorKey(event: string, localOperator: string): { operator: string; key: string; from: string } | null {
  const id = readBinding(event)?.operators?.[localOperator];
  const stored = id ? readSecret(keyName(event, id)) : null;
  return id && stored ? { operator: id, key: stored.value, from: stored.from } : null;
}
