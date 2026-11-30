// What the runtime throws when it gets data that breaks its contract (design doc 1.4, 0.1 #8): a
// hand-edited AST, a malformed condition, a bad team id. Config problems are Diagnostics instead,
// and problems in score input are result warnings; neither throws.

export type EngineErrorCode =
  /** An AST validateAst rejects was to be evaluated. */
  | "E_AST_INVALID"
  /** A variable the formula reads has no number (an engine bug). */
  | "E_VAR_MISSING"
  /** A condition of the wrong shape: unknown operator (matches included), several kinds at once. */
  | "E_COND_MALFORMED"
  /** A condition deeper or larger than the limits (design doc 7.1). */
  | "E_COND_LIMIT"
  /** A reference inside the config is broken (a track opens a division that is not defined). */
  | "E_CONFIG"
  /** Input of the wrong shape: a bad member id, duplicates, too many members, bad digits. */
  | "E_INPUT";

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  /** Where and why, in Korean: a path, then the reason. Never anyone's input value. */
  readonly detail: string[];

  constructor(code: EngineErrorCode, detail: string[]) {
    super(`${code}: ${detail.join(" ")}`);
    this.name = "EngineError";
    this.code = code;
    this.detail = detail;
  }
}
