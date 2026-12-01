// selfTest (design doc 1.2, D71): runs fixed vectors inside the bundle, so a deployed backend can tell that this
// Apps Script runtime computes like the kit's tests (SPEC 7.5, U15). health reports the result (BE-7).
import { evaluateCondition } from "./conditions.js";
import { checkFormat, validateApplication } from "./intake.js";
import { recruitState, trackWindows } from "./schedule.js";
import { SELF_TEST_VECTORS } from "./selftest-vectors.js";
import { isoToMs, roundHalfAway } from "./util.js";

const FNS: Record<string, (...args: never[]) => unknown> = { evaluateCondition, roundHalfAway, isoToMs, checkFormat, trackWindows, validateApplication, recruitState };

/** ok when every vector gives its expected value; failures name the vectors that did not (or threw). */
export function selfTest(): { ok: boolean; failures: string[] } {
  const failures: string[] = [];
  for (const v of SELF_TEST_VECTORS) {
    try {
      let got = (FNS[v.fn] as (...args: unknown[]) => unknown).apply(null, JSON.parse(JSON.stringify(v.args)) as unknown[]);
      for (const part of v.pick ? v.pick.split(".") : []) got = (got as Record<string, unknown>)[part];
      if (JSON.stringify(got) !== JSON.stringify(v.want)) failures.push(v.name);
    } catch (e) {
      failures.push(v.name);
    }
  }
  return { ok: failures.length === 0, failures };
}
