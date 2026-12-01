// Entry of the rules bundle (design doc 1.2): dist/rules.gs.js is the backend's Rules.gs and dist/rules.min.js the
// site's kit/<version>/rules.js, both defining the global `SHK`. Only what the backend and the site decide with:
// no formula engine, scoring or prizes (D1: the backend does not compute scores).
export type * from "./types.js";
export { EngineError } from "./errors.js";
export { hasOwn, isoToMs, roundHalfAway } from "./util.js";
export { COND_OPS, evaluateCondition } from "./conditions.js";
export { TEAM_RULES, divisionNeedsReview, freezeDivision, resolveDivision, teamRuleHolds } from "./divisions.js";
export { BUILTIN_CONSENTS, FIELD_MAX_LENGTH, FORMAT_PRESETS, checkApplicantEligibility, checkFormat, validateApplication } from "./intake.js";
export { recruitState, trackWindows } from "./schedule.js";
export { readConfigShape } from "./config-shape.js";
export { selfTest } from "./selftest.js";
