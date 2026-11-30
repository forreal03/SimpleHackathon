// Formula source → AST (design doc 2.1–2.3, 2.8): a tokenizer and a recursive-descent parser that
// follows the grammar rule by rule. Node-side only; the server receives the AST and never parses.
// Name resolution and suggestions live in diagnose.ts.
import { COMPARISONS, FUNCTIONS, LIMITS, RESERVED_WORDS, arityText, isForbiddenPart, isFuncName, isSmallInt } from "../runtime/formula/ast.js";
import { validateAst } from "../runtime/formula/validate.js";
import { FORMULA_ERRORS, FORMULA_HINTS } from "../runtime/messages.js";
import type { Ast, BinaryOp, CompileError, CompileErrorCode, CompileResult, FuncName } from "../runtime/types.js";
import { fmt } from "../runtime/util.js";
import { nameCase, unknownFunction, unknownName, type NameProblem } from "./diagnose.js";

type Args = Record<string, string | number>;
type MessageKey = keyof typeof FORMULA_ERRORS;

/**
 * Parses a formula and checks every variable against `allowed` (see scoringVariables). Problems carry a
 * 0-based `pos` and a code, and their Korean messages say where ("12번째 글자 근처: ..."). Grammar,
 * token and limit errors stop at the first one; unknown names, unknown functions and argument counts
 * are all reported, in source order.
 */
export function compileFormula(source: string, allowed: readonly string[]): CompileResult {
  if (source.length > LIMITS.length) return { ok: false, errors: [{ pos: LIMITS.length, code: "F_TOO_LONG", message: fmt(FORMULA_ERRORS.F_TOO_LONG, { n: source.length }) }] };
  if (/^[ \t\n\r]*$/.test(source)) return { ok: false, errors: [{ pos: 0, code: "F_EMPTY", message: FORMULA_ERRORS.F_EMPTY }] };
  const parser = new Parser(source, allowed);
  let ast: Ast | null = null;
  try {
    ast = parser.parse();
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    parser.errors.push(e.error);
  }
  if (parser.errors.length > 0 || !ast) return { ok: false, errors: parser.errors.sort((a, b) => a.pos - b.pos) };
  // The runtime re-checks every AST; a parser result it would reject is a bug, never a valid formula.
  if (!validateAst(ast, allowed).ok) return { ok: false, errors: [{ pos: 0, code: "F_INTERNAL", message: FORMULA_ERRORS.F_INTERNAL }] };
  return { ok: true, ast };
}

function located(pos: number, code: CompileErrorCode, message: string, suggestion?: string): CompileError {
  return { pos, code, message: `${pos + 1}번째 글자 근처: ${message}`, ...(suggestion ? { suggestion } : {}) };
}

/** Thrown for problems after which parsing cannot go on. */
class Stop extends Error {
  constructor(readonly error: CompileError) {
    super(error.message);
  }
}

const stop = (pos: number, code: CompileErrorCode, key: MessageKey = code as MessageKey, args: Args = {}) => new Stop(located(pos, code, fmt(FORMULA_ERRORS[key], args)));
const stopWith = (pos: number, p: NameProblem) => new Stop(located(pos, p.code, p.message, p.suggestion));

interface Token {
  t: "num" | "name" | "kw" | "op" | "(" | ")" | "," | "end";
  s: string;
  pos: number;
}

/** Longest first, so "<=" wins over "<". */
const OPERATORS = ["<=", ">=", "==", "!=", "<", ">", "+", "-", "*", "/", "^"];
const HINTED = ["=", "!", "&", "|", "%"] as const;
const isDigit = (ch: string | undefined) => ch !== undefined && ch >= "0" && ch <= "9";
const PART_RE = /^[a-z_][a-z0-9_]*$/;

function tokenize(src: string, allowed: readonly string[]): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const push = (t: Token["t"], start: number) => tokens.push({ t, s: src.slice(start, i), pos: start });
  while (i < src.length) {
    const ch = src[i]!;
    const start = i;
    if (" \t\n\r".indexOf(ch) >= 0) i++;
    else if (isDigit(ch)) {
      while (isDigit(src[i])) i++;
      if (src[i] === ".") {
        if (!isDigit(src[i + 1])) throw stop(i, "F_NUMBER", "F_NUMBER", { detail: FORMULA_HINTS.dot });
        for (i++; isDigit(src[i]); ) i++;
      }
      if (/[A-Za-z_.]/.test(src[i] ?? "")) throw stop(i, "F_NUMBER", "F_NUMBER", { detail: src[i] === "." ? FORMULA_HINTS.twice : FORMULA_HINTS.glued });
      if (Number(src.slice(start, i)) > LIMITS.number) throw stop(start, "F_NUMBER_LIMIT");
      push("num", start);
    } else if (/[A-Za-z_]/.test(ch)) {
      while (/[A-Za-z0-9_.]/.test(src[i] ?? "")) i++;
      const run = src.slice(start, i);
      const parts = run.split(".");
      if (/[A-Z]/.test(run)) throw stopWith(start, nameCase(run, allowed));
      if (parts.length > 3 || run.length > LIMITS.name || !parts.every((p) => PART_RE.test(p))) throw stop(start, "F_NAME_SEGMENTS", "F_NAME_SEGMENTS", { run });
      const forbidden = parts.find(isForbiddenPart);
      if (forbidden !== undefined) throw stop(start, "F_FORBIDDEN_NAME", "F_FORBIDDEN_NAME", { seg: forbidden });
      const reserved = parts.find((p) => RESERVED_WORDS.indexOf(p) >= 0);
      if (reserved !== undefined && parts.length > 1) throw stop(start, "F_RESERVED", "F_RESERVED", { word: reserved });
      push(reserved !== undefined ? "kw" : "name", start);
    } else if (ch === "(" || ch === ")" || ch === ",") {
      i++;
      push(ch, start);
    } else if (ch === "." && isDigit(src[i + 1])) {
      throw stop(i, "F_NUMBER", "F_NUMBER", { detail: FORMULA_HINTS.lead });
    } else {
      const op = OPERATORS.find((o) => src.startsWith(o, i));
      if (!op) {
        const hint = HINTED.indexOf(ch as (typeof HINTED)[number]) >= 0 ? FORMULA_HINTS[ch as (typeof HINTED)[number]] : "";
        throw stop(i, "F_CHAR", "F_CHAR", { ch: String.fromCodePoint(src.codePointAt(i) ?? 0), hint });
      }
      i += op.length;
      push("op", start);
    }
  }
  tokens.push({ t: "end", s: "", pos: src.length });
  return tokens;
}

/** The grammar of design doc 2.1, one method per rule. */
class Parser {
  readonly errors: CompileError[] = [];
  private tokens: Token[] = [];
  private at = 0;
  /** Nesting of brackets, calls and prefix operators, checked before going down (design doc 2.3 ①). */
  private level = 0;
  private nodes = 0;
  private readonly depthOf = new Map<Ast, number>();
  private readonly posOf = new Map<Ast, number>();

  constructor(
    private readonly source: string,
    private readonly allowed: readonly string[],
  ) {}

  parse(): Ast {
    this.tokens = tokenize(this.source, this.allowed);
    const ast = this.or();
    if (this.peek().t !== "end") this.afterValue(this.peek());
    return ast;
  }

  private peek = (): Token => this.tokens[this.at]!;
  private take = (): Token => this.tokens[this.peek().t === "end" ? this.at : this.at++]!;
  private isOp = (s: string): boolean => this.peek().t === "op" && this.peek().s === s;
  private isKw = (s: string): boolean => this.peek().t === "kw" && this.peek().s === s;
  private enter = (pos: number): void => {
    if (++this.level > LIMITS.depth) throw stop(pos, "F_DEPTH_LIMIT");
  };

  /** Left-associative chain: sub ( op sub )*. */
  private chain(sub: () => Ast, match: () => boolean): Ast {
    let a = sub();
    while (match()) {
      const op = this.take();
      a = this.node({ k: "b", o: op.s as BinaryOp, a, b: sub() }, op.pos);
    }
    return a;
  }

  private or = (): Ast => this.chain(this.and, () => this.isKw("or"));
  private and = (): Ast => this.chain(this.not, () => this.isKw("and"));
  private add = (): Ast => this.chain(this.mul, () => this.isOp("+") || this.isOp("-"));
  private mul = (): Ast => this.chain(this.unary, () => this.isOp("*") || this.isOp("/"));

  private not = (): Ast => {
    if (!this.isKw("not")) return this.cmp();
    const tok = this.take();
    this.enter(tok.pos);
    const a = this.not();
    this.level--;
    return this.node({ k: "u", o: "not", a }, tok.pos);
  };

  /** cmp := add ( CMP add )?, so comparisons do not chain. */
  private cmp(): Ast {
    const isCmp = () => this.peek().t === "op" && COMPARISONS.indexOf(this.peek().s) >= 0;
    const a = this.add();
    if (!isCmp()) return a;
    const op = this.take();
    const node = this.node({ k: "b", o: op.s as BinaryOp, a, b: this.add() }, op.pos);
    if (isCmp()) throw stop(this.peek().pos, "F_CMP_CHAIN");
    return node;
  }

  /** unary := "-" unary | pow, where the operand of "-" may not be a bare a^b. */
  private unary = (): Ast => {
    if (!this.isOp("-")) return this.pow().node;
    const minus = this.take();
    this.enter(minus.pos);
    let a: Ast;
    if (this.isOp("-")) a = this.unary();
    else {
      const p = this.pow();
      if (p.powered) throw stop(minus.pos, "F_NEG_POW");
      a = p.node;
    }
    this.level--;
    return this.node({ k: "u", o: "-", a }, minus.pos);
  };

  /** pow := primary ( "^" EXP )?, where EXP is the literal 0–4 and another "^" may not follow. */
  private pow(): { node: Ast; powered: boolean } {
    const a = this.primary();
    if (!this.isOp("^")) return { node: a, powered: false };
    const caret = this.take();
    const e = this.take();
    if (e.t !== "num" || !/^[0-4]$/.test(e.s)) throw stop(e.pos, "F_EXPONENT");
    const node = this.node({ k: "b", o: "^", a, b: this.node({ k: "n", v: Number(e.s) }, e.pos) }, caret.pos);
    if (this.isOp("^")) throw stop(this.peek().pos, "F_POW_CHAIN");
    return { node, powered: true };
  }

  private primary(): Ast {
    const tok = this.take();
    if (tok.t === "num") return this.node({ k: "n", v: Number(tok.s) }, tok.pos);
    if (tok.t === "name") return this.peek().t === "(" ? this.call(tok) : this.variable(tok);
    if (tok.t === "(") {
      this.enter(tok.pos);
      const inner = this.or();
      if (this.peek().t === "end") throw stop(tok.pos, "F_PAREN");
      if (this.take().t !== ")") this.afterValue(this.tokens[this.at - 1]!);
      this.level--;
      return inner;
    }
    if (tok.t === "kw") throw tok.s === "not" ? stop(tok.pos, "F_NOT_PLACEMENT") : stop(tok.pos, "F_RESERVED", "F_RESERVED", { word: tok.s });
    if (tok.t === "end") throw stop(tok.pos, "F_EXPECTED_VALUE");
    const prev = this.tokens[this.at - 2];
    const hint = tok.s === "*" && prev?.s === "*" ? FORMULA_HINTS.pow : "";
    throw stop(tok.pos, "F_EXPECTED_VALUE", "F_EXPECTED_VALUE_TOK", { tok: tok.s, hint });
  }

  private call(name: Token): Ast {
    const open = this.take();
    this.enter(open.pos);
    const args: Ast[] = [];
    if (this.peek().t === ")") this.take();
    else {
      for (;;) {
        if (args.length === LIMITS.args) throw stop(this.peek().pos, "F_ARG_LIMIT");
        args.push(this.or());
        const tok = this.take();
        if (tok.t === ")") break;
        if (tok.t === ",") continue;
        if (tok.t === "end") throw stop(open.pos, "F_PAREN");
        throw stop(tok.pos, "F_COMMA", "F_COMMA_MISSING", { tok: tok.s });
      }
    }
    this.level--;
    const f = name.s;
    if (!isFuncName(f)) this.report(name.pos, unknownFunction(f));
    else if (args.length < FUNCTIONS[f].min || args.length > FUNCTIONS[f].max) {
      this.report(name.pos, { code: "F_ARITY", message: fmt(FORMULA_ERRORS.F_ARITY, { f, want: arityText(f), n: args.length }) });
    } else if (f === "round" && args.length === 2 && !isSmallInt(args[1], LIMITS.roundDigits)) {
      this.report(this.posOf.get(args[1]!) ?? name.pos, { code: "F_ROUND_DIGITS", message: FORMULA_ERRORS.F_ROUND_DIGITS });
    }
    return this.node({ k: "c", f: f as FuncName, a: args }, name.pos);
  }

  private variable(tok: Token): Ast {
    if (this.allowed.indexOf(tok.s) < 0) this.report(tok.pos, unknownName(tok.s, this.allowed));
    return this.node({ k: "v", n: tok.s }, tok.pos);
  }

  private report = (pos: number, p: NameProblem): number => this.errors.push(located(pos, p.code, p.message, p.suggestion));

  /** Something other than an operator right after a complete value. */
  private afterValue(tok: Token): never {
    if (tok.t === ")") throw stop(tok.pos, "F_PAREN", "F_PAREN_CLOSE");
    if (tok.t === ",") throw stop(tok.pos, "F_COMMA");
    throw stop(tok.pos, "F_EXPECTED_OPERATOR", "F_EXPECTED_OPERATOR", { tok: tok.s });
  }

  /** Registers a new node, enforcing the node limit and the AST depth (design doc 2.3 ②) at the token that made it. */
  private node<T extends Ast>(node: T, pos: number): T {
    const children: Ast[] = node.k === "u" ? [node.a] : node.k === "b" ? [node.a, node.b] : node.k === "c" ? node.a : [];
    let depth = 1;
    for (const child of children) depth = Math.max(depth, 1 + (this.depthOf.get(child) ?? 1));
    if (++this.nodes > LIMITS.nodes) throw stop(pos, "F_NODE_LIMIT");
    if (depth > LIMITS.depth) throw stop(pos, "F_DEPTH_LIMIT");
    this.depthOf.set(node, depth);
    this.posOf.set(node, pos);
    return node;
  }
}
