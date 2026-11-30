import { describe, expect, it } from "vitest";
import { compileFormula } from "../src/formula/parse.js";
import { suggestName } from "../src/formula/diagnose.js";
import { EngineError } from "../src/runtime/errors.js";
import { evaluate } from "../src/runtime/formula/evaluate.js";
import { validateAst } from "../src/runtime/formula/validate.js";
import { scoringVariables } from "../src/runtime/scoring.js";
import { roundHalfAway } from "../src/runtime/util.js";
import type { Ast, CompileError } from "../src/runtime/types.js";
import { REFERENCE_CRITERIA, REFERENCE_FORMULA } from "./helpers.js";

const WITH_VOTES = scoringVariables(REFERENCE_CRITERIA, true);
const WITHOUT_VOTES = scoringVariables(REFERENCE_CRITERIA, false);
const FUNCTION_LIST = "min, max, sum, avg, abs, sqrt, round, floor, ceil, clamp, if";

function compile(source: string, allowed: readonly string[]): Ast {
  const result = compileFormula(source, allowed);
  if (!result.ok) throw new Error(result.errors.map((e) => e.message).join("\n"));
  return result.ast;
}

/** Compiles with exactly the given variables allowed, then evaluates. */
function run(source: string, vars: Record<string, number> = {}): number {
  return evaluate(compile(source, Object.keys(vars)), vars).value;
}

function errorsOf(source: string, allowed: readonly string[] = []): CompileError[] {
  const result = compileFormula(source, allowed);
  if (result.ok) throw new Error(`expected "${source}" to fail`);
  return result.errors;
}

const firstError = (source: string, allowed: readonly string[] = []) => errorsOf(source, allowed)[0]!.message;
const firstCode = (source: string, allowed: readonly string[] = []) => errorsOf(source, allowed)[0]!.code;

const num = (v: number): Ast => ({ k: "n", v });
/** `depth` unary minus nodes around `leaf`, built without recursion. */
function nest(depth: number, leaf: Ast): Ast {
  let node = leaf;
  for (let i = 0; i < depth; i++) node = { k: "u", o: "-", a: node };
  return node;
}

/** The EngineError `fn` throws. */
function engineError(fn: () => unknown): EngineError {
  try {
    fn();
  } catch (e) {
    if (e instanceof EngineError) return e;
    throw e;
  }
  throw new Error("expected an EngineError");
}

describe("formula: precedence and associativity", () => {
  it("takes ^ with an integer literal 0-4 only, without chaining (SPEC 7.6 #1)", () => {
    expect(run("2^3")).toBe(8);
    expect(run("(2^3)^2")).toBe(64);
    expect(run("2 * 3 ^ 2")).toBe(18);
    expect(run("x^0 + x^4", { x: 3 })).toBe(82);
    expect(run("0^0")).toBe(1);
    expect(compile("2^3", [])).toEqual({ k: "b", o: "^", a: num(2), b: num(3) });
    expect(firstCode("2^3^2")).toBe("F_POW_CHAIN");
    expect(firstError("2^3^2")).toBe("4번째 글자 근처: 거듭제곱(^)은 이어 쓸 수 없습니다. (a^2)^2처럼 괄호로 묶어 주세요.");
    for (const bad of ["2^-1", "2^0.5", "2^x", "2^(2)", "2^5", "2^02", "2^"]) expect(firstCode(bad, ["x"]), bad).toBe("F_EXPONENT");
    expect(firstError("2^5")).toBe("3번째 글자 근처: 거듭제곱(^)의 지수는 0, 1, 2, 3, 4 중 하나를 숫자로 바로 적어야 합니다. 제곱근은 sqrt(x)를 쓰세요.");
  });

  it("refuses -a^b without brackets (SPEC 7.6 #2)", () => {
    expect(firstCode("-2^2")).toBe("F_NEG_POW");
    expect(firstError("1 + -x^2", ["x"])).toBe("5번째 글자 근처: 괄호 없이 -a^b를 쓸 수 없습니다. -(a^b) 또는 (-a)^b로 적어 주세요.");
    expect(firstCode("-(2)^2")).toBe("F_NEG_POW");
    expect(errorsOf("- -2^2")[0]!.pos).toBe(2);
    expect(run("-(2^2)")).toBe(-4);
    expect(run("(-2)^2")).toBe(4);
    expect(run("-2")).toBe(-2);
    expect(compile("-2", [])).toEqual({ k: "u", o: "-", a: num(2) });
  });

  it("orders arithmetic and keeps + - * / left-associative", () => {
    expect(run("1 + 2 * 3")).toBe(7);
    expect(run("(1 + 2) * 3")).toBe(9);
    expect(run("10 - 4 - 3")).toBe(3);
    expect(run("64 / 4 / 2")).toBe(8);
    expect(run("- - 2")).toBe(2);
    expect(run("2 * -3")).toBe(-6);
    expect(compile(" 1 +\n2 * 3 ", [])).toEqual(compile("1+2*3", []));
  });

  it("puts comparison below arithmetic, then not, and, or", () => {
    expect(run("1 + 2 < 4")).toBe(1);
    expect(run("not 0 + 1")).toBe(0);
    expect(run("not 1 < 0")).toBe(1);
    expect(run("1 or 0 and 0")).toBe(1);
    expect(run("(1 or 0) and 0")).toBe(0);
    expect(run("not 0 and 0")).toBe(0);
    expect(run("not (0 and 0)")).toBe(1);
    expect(run("not not 3")).toBe(1);
    expect(run("(1 < 2) == 1")).toBe(1);
    expect(run("1 and not 0")).toBe(1);
    expect(run("(not 1) + 1")).toBe(1);
    expect(run("if(not x, 1, 2)", { x: 0 })).toBe(1);
  });

  it("rejects what the grammar does not allow", () => {
    expect(firstCode("1 < 2 < 3")).toBe("F_CMP_CHAIN");
    expect(firstError("1 == 1 != 0")).toContain("비교 연산자는 한 번에 하나만");
    expect(run("(1 < 2) < 3")).toBe(1);
    for (const bad of ["1 + not 0", "-not 1", "1 < not 0"]) expect(firstCode(bad), bad).toBe("F_NOT_PLACEMENT");
    expect(firstError("-not 1")).toContain('"not"은 이 자리에 바로 쓸 수 없습니다');
  });

  it("builds the AST of design doc 2.4 for the guarded reference formula", () => {
    const ast = compile("0.85 * judge + if(avg_votes > 0, 15 * sqrt(min(1, votes / (2 * avg_votes))), 0)", WITH_VOTES);
    expect(ast).toEqual({
      k: "b",
      o: "+",
      a: { k: "b", o: "*", a: num(0.85), b: { k: "v", n: "judge" } },
      b: {
        k: "c",
        f: "if",
        a: [
          { k: "b", o: ">", a: { k: "v", n: "avg_votes" }, b: num(0) },
          {
            k: "b",
            o: "*",
            a: num(15),
            b: { k: "c", f: "sqrt", a: [{ k: "c", f: "min", a: [num(1), { k: "b", o: "/", a: { k: "v", n: "votes" }, b: { k: "b", o: "*", a: num(2), b: { k: "v", n: "avg_votes" } } }] }] },
          },
          num(0),
        ],
      },
    });
    expect(validateAst(JSON.parse(JSON.stringify(ast)), WITH_VOTES).ok).toBe(true);
  });
});

describe("formula: semantics", () => {
  it("gives 1/0 for comparisons and logic, any non-zero being true", () => {
    expect([run("1 < 2"), run("2 <= 2"), run("3 > 4"), run("3 >= 4"), run("2 == 2"), run("2 != 2")]).toEqual([1, 1, 0, 0, 1, 0]);
    expect([run("2 and 3"), run("0 or 7"), run("0 or 0"), run("not 5"), run("not 0"), run("if(-1, 10, 20)")]).toEqual([1, 1, 0, 0, 1, 10]);
  });

  it("divides by zero to 0 with a DIV0 warning at the operation (SPEC 7.6 #3)", () => {
    expect(evaluate(compile("1 / 0", []), {})).toEqual({ value: 0, warnings: [{ code: "DIV0", path: "$" }] });
    expect(evaluate(compile("1 / 0 + 5", []), {})).toEqual({ value: 5, warnings: [{ code: "DIV0", path: "$.a" }] });
    expect(run("0 / 0 + 5")).toBe(5);
    expect(run("-5 / 0 - 1")).toBe(-1);
    // An unguarded popular part in a group without votes: 0, and the warning says so.
    const unguarded = evaluate(compile("15 * sqrt(min(1, votes / (2 * avg_votes)))", ["votes", "avg_votes"]), { votes: 4, avg_votes: 0 });
    expect(unguarded).toEqual({ value: 0, warnings: [{ code: "DIV0", path: "$.b.a[0].a[1]" }] });
    // The guard of SPEC appendix C keeps it quiet.
    const guarded = evaluate(compile("if(avg_votes > 0, 15 * sqrt(min(1, votes / (2 * avg_votes))), 0)", ["votes", "avg_votes"]), { votes: 4, avg_votes: 0 });
    expect(guarded).toEqual({ value: 0, warnings: [] });
  });

  it("keeps one warning per (code, path), in the order they happened", () => {
    const ast = compile("sum(1 / x, 1 / x, sqrt(-1), sqrt(x - 1))", ["x"]);
    expect(evaluate(ast, { x: 0 }).warnings).toEqual([
      { code: "DIV0", path: "$.a[0]" },
      { code: "DIV0", path: "$.a[1]" },
      { code: "SQRT_NEG", path: "$.a[2]" },
      { code: "SQRT_NEG", path: "$.a[3]" },
    ]);
    expect(evaluate(compile("if(x, 1, 1 / x) + if(x, 1, 1 / x)", ["x"]), { x: 0 }).warnings).toHaveLength(2);
  });

  it("evaluates only the chosen branch of if", () => {
    const pick = (cond: number) => evaluate(compile(`if(${cond}, 2, missing)`, ["missing"]), {});
    expect(pick(1).value).toBe(2);
    expect(engineError(() => pick(0)).code).toBe("E_VAR_MISSING");
    expect(evaluate(compile("if(1, 1, sqrt(-8))", []), {})).toEqual({ value: 1, warnings: [] });
    expect(evaluate(compile("if(0, 1, sqrt(-8))", []), {})).toEqual({ value: 0, warnings: [{ code: "SQRT_NEG", path: "$.a[2]" }] });
  });

  it("short-circuits and / or", () => {
    const ev = (source: string) => evaluate(compile(source, ["missing"]), {}).value;
    expect(ev("0 and missing")).toBe(0);
    expect(ev("1 or missing")).toBe(1);
    expect(() => ev("1 and missing")).toThrow('"missing"');
    expect(() => ev("0 or missing")).toThrow('"missing"');
  });

  it("turns every non-finite result into 0 with NONFINITE", () => {
    expect(evaluate(compile("((1000000000 ^ 4) ^ 4) ^ 3", []), {})).toEqual({ value: 0, warnings: [{ code: "NONFINITE", path: "$" }] });
    const big = compile("x * x + 1", ["x"]);
    expect(evaluate(big, { x: 1e200 })).toEqual({ value: 1, warnings: [{ code: "NONFINITE", path: "$.a" }] });
    expect(evaluate(compile("x + 1", ["x"]), { x: Infinity })).toEqual({ value: 1, warnings: [{ code: "NONFINITE", path: "$.a" }] });
    expect(evaluate(compile("sum(x, x)", ["x"]), { x: 1e308 }).warnings).toEqual([{ code: "NONFINITE", path: "$" }]);
    expect(Object.is(run("-0"), 0)).toBe(true);
    expect(Object.is(run("0 * -1"), 0)).toBe(true);
  });

  it("multiplies ^ out from the left, so results match on every engine", () => {
    expect(run("x^3", { x: 1.1 })).toBe(1.1 * 1.1 * 1.1);
    expect(run("x^2", { x: -3 })).toBe(9);
  });

  it("throws E_VAR_MISSING on a variable missing from the values instead of guessing", () => {
    const missing = engineError(() => evaluate({ k: "v", n: "judge" }, {}));
    expect(missing.code).toBe("E_VAR_MISSING");
    expect(missing.detail).toEqual(["$", '수식 변수 "judge"의 값이 없습니다.']);
    expect(() => evaluate({ k: "v", n: "judge" }, { judge: "80" } as unknown as Record<string, number>)).toThrow("judge");
    // Only own properties are variables, never inherited ones.
    expect(() => evaluate({ k: "v", n: "judge" }, Object.create({ judge: 5 }) as Record<string, number>)).toThrow("judge");
  });
});

describe("formula: functions", () => {
  it("computes min, max, sum, avg with one or more arguments", () => {
    expect(run("min(3, 1, 2)")).toBe(1);
    expect(run("max(3, 1, 2)")).toBe(3);
    expect(run("sum(1, 2, 3)")).toBe(6);
    expect(run("avg(1, 2, 3, 4)")).toBe(2.5);
    expect(run("min(5)")).toBe(5);
  });

  it("computes abs, sqrt (0 and SQRT_NEG for negatives), floor, ceil, clamp", () => {
    expect(run("abs(-3)")).toBe(3);
    expect(run("sqrt(16)")).toBe(4);
    expect(evaluate(compile("sqrt(-4)", []), {})).toEqual({ value: 0, warnings: [{ code: "SQRT_NEG", path: "$" }] });
    expect(run("sqrt(-4) + 1")).toBe(1);
    expect(run("floor(-1.5)")).toBe(-2);
    expect(run("ceil(1.2)")).toBe(2);
    expect(Object.is(run("ceil(-0.5)"), 0)).toBe(true);
    expect([run("clamp(5, 0, 3)"), run("clamp(-1, 0, 3)"), run("clamp(2, 0, 3)"), run("clamp(2, 5, 3)")]).toEqual([3, 0, 2, 3]);
  });

  it("rounds halves away from zero at 0-6 digits after clearing binary error", () => {
    expect(run("round(2.5)")).toBe(3);
    expect(run("round(-2.5)")).toBe(-3);
    expect(run("round(1.005, 2)")).toBe(1.01);
    expect(run("round(2.675, 2)")).toBe(2.68);
    expect(run("round(1.45, 1)")).toBe(1.5);
    expect(run("round(-1.005, 2)")).toBe(-1.01);
    expect(run("round(0.03 * 7.5, 2)")).toBe(0.23);
    expect(run("round(0.09 * 15, 1)")).toBe(1.4);
    expect(run("round(1.23456789, 6)")).toBe(1.234568);
    expect(Object.is(run("round(-0.4)"), 0)).toBe(true);
  });

  it("checks argument counts and allows at most 16 arguments", () => {
    expect(firstError("min()")).toBe('1번째 글자 근처: "min" 함수는 인자를 1개 이상 받습니다(지금 0개).');
    expect(firstError("abs(1, 2)")).toBe('1번째 글자 근처: "abs" 함수는 인자를 1개 받습니다(지금 2개).');
    expect(firstError("1 + clamp(1, 2)")).toBe('5번째 글자 근처: "clamp" 함수는 인자를 3개 받습니다(지금 2개).');
    expect(firstError("round(1, 2, 3)")).toBe('1번째 글자 근처: "round" 함수는 인자를 1~2개 받습니다(지금 3개).');
    expect(errorsOf("if(1, 2)")[0]).toMatchObject({ code: "F_ARITY" });
    const args = (n: number) => `sum(${Array.from({ length: n }, () => "1").join(",")})`;
    expect(run(args(16))).toBe(16);
    expect(errorsOf(args(17))[0]).toMatchObject({ code: "F_ARG_LIMIT", pos: 36, message: "37번째 글자 근처: 함수 인자는 16개까지 쓸 수 있습니다." });
  });

  it("wants round digits as an integer literal from 0 to 6", () => {
    for (const digits of ["7", "x", "2.5", "-1", "1 + 1"]) {
      expect(firstError(`round(1.5, ${digits})`, ["x"])).toContain('"round" 함수의 두 번째 인자(자릿수)는 0~6 사이의 정수');
    }
    expect(errorsOf("round(1.5, 7)")[0]).toMatchObject({ pos: 11, code: "F_ROUND_DIGITS" });
  });
});

describe("formula: limits", () => {
  it("allows 500 characters of source, not 501", () => {
    expect(compileFormula(`1${" ".repeat(499)}`, []).ok).toBe(true);
    expect(errorsOf(`1${" ".repeat(500)}`)).toEqual([{ pos: 500, code: "F_TOO_LONG", message: "식이 너무 깁니다. 500자까지 쓸 수 있습니다(지금 501자)." }]);
  });

  it("allows 200 nodes, not 201", () => {
    const sums = (n: number) => `sum(${Array.from({ length: n }, () => "sum(1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1)").join(",")})`;
    // 1 + 11 × 17 nodes, then "+" and a sum of k ones (k + 1 nodes): 200 with k = 10.
    expect(compileFormula(`${sums(11)} + sum(1,1,1,1,1,1,1,1,1,1)`, []).ok).toBe(true);
    expect(errorsOf(`${sums(11)} + sum(1,1,1,1,1,1,1,1,1,1,1)`)[0]).toMatchObject({ code: "F_NODE_LIMIT", message: expect.stringContaining("노드는 200개까지") });
  });

  it("allows nesting and AST depth 32, not 33", () => {
    const calls = (n: number) => `${"abs(".repeat(n)}1${")".repeat(n)}`;
    expect(run(calls(31))).toBe(1);
    expect(errorsOf(calls(32))[0]).toMatchObject({ code: "F_DEPTH_LIMIT", message: expect.stringContaining("32단계까지") });
    const parens = (n: number) => `${"(".repeat(n)}1${")".repeat(n)}`;
    expect(run(parens(32))).toBe(1);
    expect(firstCode(parens(33))).toBe("F_DEPTH_LIMIT");
    const terms = (n: number) => Array.from({ length: n }, () => "1").join("+");
    expect(run(terms(32))).toBe(32);
    expect(firstCode(terms(33))).toBe("F_DEPTH_LIMIT");
    expect(run(`${"-".repeat(30)}1`)).toBe(1);
    expect(firstCode(`${"- ".repeat(32)}1`)).toBe("F_DEPTH_LIMIT");
    expect(firstCode(`${"(".repeat(400)}1`)).toBe("F_DEPTH_LIMIT");
  });

  it("allows numbers up to 1e9 in absolute value", () => {
    expect(run("1000000000")).toBe(1e9);
    expect(run("-1000000000")).toBe(-1e9);
    expect(errorsOf("1 + 1000000001")).toEqual([{ pos: 4, code: "F_NUMBER_LIMIT", message: "5번째 글자 근처: 숫자는 절댓값 1000000000 이하만 쓸 수 있습니다." }]);
    expect(firstCode("1000000000.5")).toBe("F_NUMBER_LIMIT");
  });

  it("reads numbers only as digits with one decimal point", () => {
    expect(firstError("1.")).toBe("2번째 글자 근처: 숫자 형식이 올바르지 않습니다. 소수점 뒤에 숫자가 있어야 합니다.");
    expect(firstError(".5")).toBe("1번째 글자 근처: 숫자 형식이 올바르지 않습니다. 0.5처럼 소수점 앞에 0을 적습니다.");
    for (const glued of ["1e5", "0x1F", "2x", "1_000"]) expect(firstError(glued), glued).toContain("숫자 바로 뒤에 글자를 붙일 수 없습니다.");
    expect(firstError("1.5.2")).toContain("소수점은 한 번만 씁니다.");
  });
});

describe("formula: names (SPEC 7.6 #4)", () => {
  it("takes lower-case ASCII names of up to three parts", () => {
    expect(run("crit.arch / critmax.arch", { "crit.arch": 20, "critmax.arch": 25 })).toBe(0.8);
    expect(run("screening.crit.idea", { "screening.crit.idea": 3 })).toBe(3);
    expect(firstCode("a.b.c.d")).toBe("F_NAME_SEGMENTS");
    expect(firstError("crit.")).toBe('1번째 글자 근처: 이름은 점(.)으로 이은 세 마디까지, 100자까지 쓸 수 있고 점 앞뒤에는 이름이 와야 합니다: "crit."');
    expect(firstCode("a..b")).toBe("F_NAME_SEGMENTS");
    expect(firstCode("crit.2nd")).toBe("F_NAME_SEGMENTS");
    expect(firstCode("a".repeat(101))).toBe("F_NAME_SEGMENTS");
  });

  it("asks for lower case and suggests the name that was meant", () => {
    expect(errorsOf("Judge + 1", WITH_VOTES)[0]).toEqual({ pos: 0, code: "F_NAME_CASE", message: '1번째 글자 근처: 이름은 영문 소문자로 적습니다: "Judge". "judge"을(를) 쓰려고 했나요?', suggestion: "judge" });
    expect(firstCode("toString + 1", WITH_VOTES)).toBe("F_NAME_CASE");
    expect(firstCode("hasOwnProperty(1)")).toBe("F_NAME_CASE");
  });

  it("never lets object built-ins through", () => {
    for (const name of ["constructor", "__proto__", "prototype", "crit.constructor", "__x"]) {
      expect(firstCode(`${name} + 1`, WITH_VOTES), name).toBe("F_FORBIDDEN_NAME");
    }
    expect(firstError("__proto__")).toBe('1번째 글자 근처: 쓸 수 없는 이름 "__proto__"입니다. __로 시작하는 이름과 constructor, prototype은 쓸 수 없습니다.');
    expect(firstCode("valueof(1)")).toBe("F_UNKNOWN_FUNCTION");
    expect(evaluate({ k: "v", n: "hasownproperty" }, { hasownproperty: 3 }).value).toBe(3);
  });

  it("reserves and, or, not, also inside a longer name", () => {
    expect(firstError("and + 1")).toBe('1번째 글자 근처: "and" 앞에 값이 와야 합니다. and, or, not은 예약어라 이름으로 쓸 수 없습니다.');
    expect(firstCode("1 + or")).toBe("F_RESERVED");
    expect(firstCode("crit.and")).toBe("F_RESERVED");
    expect(validateAst({ k: "v", n: "not" }).ok).toBe(false);
    expect(validateAst({ k: "v", n: "crit.or" }).ok).toBe(false);
  });

  it("suggests a close name for an unknown variable or function", () => {
    expect(errorsOf("jduge + 1", WITHOUT_VOTES)[0]).toEqual({ pos: 0, code: "F_UNKNOWN_NAME", message: '1번째 글자 근처: "jduge"는 쓸 수 없는 변수입니다. "judge"을(를) 쓰려고 했나요?', suggestion: "judge" });
    expect(errorsOf("crit.aarch", WITH_VOTES)[0]!.suggestion).toBe("crit.arch");
    expect(errorsOf("sqr(4)")[0]).toMatchObject({ code: "F_UNKNOWN_FUNCTION", suggestion: "sqrt" });
    expect(firstError("nothing_like_it", WITHOUT_VOTES)).toBe(`1번째 글자 근처: "nothing_like_it"는 쓸 수 없는 변수입니다. 쓸 수 있는 변수: ${WITHOUT_VOTES.join(", ")}`);
    expect(firstError("sqrt + 1")).toBe('1번째 글자 근처: "sqrt"는 쓸 수 없는 변수입니다. 함수는 sqrt(...)처럼 괄호와 함께 씁니다.');
    const many = Array.from({ length: 25 }, (_, i) => `v${i}`);
    expect(firstError("zzzzzzzz", many)).toContain(`${many.slice(0, 20).join(", ")} 외 5개`);
  });

  it("finds suggestions by OSA distance within a third of the length", () => {
    expect(suggestName("jduge", ["judges", "judge"])).toBe("judge");
    expect(suggestName("abc", ["xyz"])).toBeNull();
    expect(suggestName("ab", ["ba", "ab_"])).toBe("ba");
  });
});

describe("formula: error messages", () => {
  it("names an unknown function with its position and the functions available", () => {
    expect(errorsOf("0.85*judge+exp(1)", WITH_VOTES)).toEqual([
      { pos: 11, code: "F_UNKNOWN_FUNCTION", message: `12번째 글자 근처: 알 수 없는 함수 "exp"입니다. 쓸 수 있는 함수: ${FUNCTION_LIST}` },
    ]);
  });

  it("explains popular-vote variables while the add-on is off", () => {
    expect(errorsOf("0.85 * judge + votes", WITHOUT_VOTES)).toEqual([
      { pos: 15, code: "F_ADDON_OFF", message: '16번째 글자 근처: "votes"는 인기투표 add-on(popular_vote)이 켜져 있을 때만 쓸 수 있습니다.' },
    ]);
  });

  it("points at the bracket that is never closed", () => {
    expect(errorsOf("sqrt(min(1, 2)")).toEqual([{ pos: 4, code: "F_PAREN", message: "5번째 글자 근처: 괄호가 닫히지 않았습니다." }]);
    expect(firstError("(1 + 2")).toBe("1번째 글자 근처: 괄호가 닫히지 않았습니다.");
  });

  it("reports every unknown name, in source order", () => {
    expect(errorsOf("exp(1) + votes + foo(2)", WITHOUT_VOTES).map((e) => e.pos)).toEqual([0, 9, 17]);
  });

  it("explains syntax slips", () => {
    expect(errorsOf("")).toEqual([{ pos: 0, code: "F_EMPTY", message: "식이 비어 있습니다." }]);
    expect(firstError(" \t\n")).toBe("식이 비어 있습니다.");
    expect(firstError("1 +")).toBe("4번째 글자 근처: 식이 끝나기 전에 값(숫자, 변수, 함수, 괄호)이 하나 더 와야 합니다.");
    expect(firstError("1 + * 2")).toBe('5번째 글자 근처: "*" 앞에 값(숫자, 변수, 함수, 괄호)이 와야 합니다.');
    expect(firstError("2 ** 2")).toBe('4번째 글자 근처: "*" 앞에 값(숫자, 변수, 함수, 괄호)이 와야 합니다. 거듭제곱은 ^로 적습니다.');
    expect(errorsOf("1 2")[0]).toMatchObject({ code: "F_EXPECTED_OPERATOR", message: '3번째 글자 근처: "2" 앞에 연산자(+, -, *, /, and, or 등)가 빠졌습니다.' });
    expect(errorsOf("1)")[0]).toMatchObject({ code: "F_PAREN", message: "2번째 글자 근처: 여는 괄호 없이 닫는 괄호가 나왔습니다." });
    expect(errorsOf("1, 2")[0]).toMatchObject({ code: "F_COMMA", message: expect.stringContaining("쉼표(,)는 함수 인자 사이에만 쓸 수 있습니다.") });
    expect(errorsOf("min(1 2)")[0]).toMatchObject({ code: "F_COMMA", message: expect.stringContaining('"2" 앞에 쉼표(,)나 연산자가 빠졌습니다.') });
    expect(firstError("min(1,)")).toContain('")" 앞에 값');
    expect(errorsOf("1 # 2")).toEqual([{ pos: 2, code: "F_CHAR", message: '3번째 글자 근처: 쓸 수 없는 문자 "#"입니다.' }]);
    expect(firstError("judge = 1")).toContain("같은지 비교할 때는 ==를 씁니다.");
    expect(firstError("7 % 2")).toContain("나머지 연산은 없습니다.");
    expect(firstCode("1　2")).toBe("F_CHAR");
  });
});

describe("formula: validateAst on tampered ASTs", () => {
  const rejects = (ast: unknown, code: string, allowed?: readonly string[]) => {
    const check = validateAst(ast, allowed);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.errors.map((e) => e.code)).toContain(code);
  };

  it("rejects unknown node kinds, extra keys and operators", () => {
    rejects({ k: "x" }, "A_KIND");
    rejects({ k: "b", o: "%", a: num(1), b: num(2) }, "A_OP");
    rejects({ k: "u", o: "!", a: num(1) }, "A_OP");
    for (const notNode of [null, 5, "x", [], undefined]) rejects(notNode, "A_NOT_NODE");
    rejects({ k: "u", o: "-" }, "A_KEYS");
    rejects({ k: "n", v: 1, extra: 1 }, "A_KEYS");
    rejects({ k: "b", o: "^", a: num(2), b: num(5) }, "A_EXPONENT");
    rejects({ k: "b", o: "^", a: num(2), b: { k: "v", n: "x" } }, "A_EXPONENT");
    expect(validateAst({ k: "b", o: "^", a: num(2), b: num(4) }).ok).toBe(true);
  });

  it("rejects bad calls", () => {
    rejects({ k: "c", f: "clamp", a: [num(1), num(2)] }, "A_ARITY");
    rejects({ k: "c", f: "min", a: [] }, "A_ARITY");
    rejects({ k: "c", f: "exp", a: [num(1)] }, "A_FUNC");
    rejects({ k: "c", f: "constructor", a: [num(1)] }, "A_FUNC");
    rejects({ k: "c", f: "sum", a: {} }, "A_ARGS");
    rejects({ k: "c", f: "sum", a: Array.from({ length: 17 }, () => num(1)) }, "A_ARGS");
    rejects({ k: "c", f: "round", a: [num(1), { k: "v", n: "x" }] }, "A_ROUND_DIGITS");
  });

  it("rejects bad numbers and names", () => {
    rejects({ k: "n", v: "5" }, "A_NUMBER");
    rejects({ k: "n", v: Number.NaN }, "A_NUMBER");
    rejects({ k: "n", v: 1e10 }, "A_NUMBER");
    expect(validateAst({ k: "n", v: -5 }).ok).toBe(true);
    for (const n of ["a b", "a.b.c.d", "Judge", "__proto__", "crit.prototype", "x".repeat(101)]) rejects({ k: "v", n }, "A_NAME");
    rejects({ k: "v", n: "votes" }, "A_VAR_NOT_ALLOWED", ["judge"]);
    expect(validateAst({ k: "v", n: "votes" }).ok).toBe(true);
  });

  it("stops at the depth and node limits", () => {
    expect(validateAst(nest(31, num(1))).ok).toBe(true);
    rejects(nest(32, num(1)), "A_DEPTH_LIMIT");
    rejects(nest(100000, num(1)), "A_DEPTH_LIMIT");
    const sums = (n: number) => ({ k: "c", f: "sum", a: Array.from({ length: n }, () => ({ k: "c", f: "sum", a: Array.from({ length: 16 }, () => num(1)) })) });
    rejects(sums(16), "A_NODE_LIMIT");
  });

  it("says where the problem is", () => {
    const check = validateAst({ k: "b", o: "+", a: num(1), b: { k: "c", f: "max", a: [num(1), { k: "q" }] } });
    expect(check).toEqual({ ok: false, errors: [{ path: "$.b.a[1]", code: "A_KIND", message: '알 수 없는 노드 종류 "q"입니다.' }] });
  });

  it("refuses to evaluate what it rejects with E_AST_INVALID", () => {
    const e = engineError(() => evaluate({ k: "c", f: "constructor", a: [] } as unknown as Ast, {}));
    expect(e.code).toBe("E_AST_INVALID");
    expect(e.detail[0]).toBe("수식 AST가 올바르지 않아 계산하지 않았습니다.");
    expect(() => evaluate({ k: "n", v: "5" } as unknown as Ast, {})).toThrow("$: 숫자 노드의 값은");
  });
});

describe("formula: reference case (SPEC appendix C, D)", () => {
  const popularPart = compile("if(avg_votes > 0, 15 * sqrt(min(1, votes / (2 * avg_votes))), 0)", WITH_VOTES);
  const reference = compile(REFERENCE_FORMULA, WITH_VOTES);

  it("gives the popular-vote part of the table (10 teams, 180 votes, average 18)", () => {
    const table: [number, number][] = [[80, 15], [36, 15], [27, 12.99], [18, 10.61], [9, 7.5], [3, 4.33], [0, 0]];
    for (const [votes, expected] of table) {
      expect(roundHalfAway(evaluate(popularPart, { votes, avg_votes: 18 }).value, 2)).toBe(expected);
    }
  });

  it("gives S = 80.99 and S = 63.83", () => {
    expect(roundHalfAway(evaluate(reference, { judge: 80, votes: 27, avg_votes: 18 }).value, 2)).toBe(80.99);
    expect(roundHalfAway(evaluate(reference, { judge: 70, votes: 3, avg_votes: 18 }).value, 2)).toBe(63.83);
    expect(evaluate(reference, { judge: 70, votes: 0, avg_votes: 0 })).toEqual({ value: 59.5, warnings: [] });
  });

  it("needs the popular_vote add-on for the reference formula, not for its tie_break", () => {
    expect(errorsOf(REFERENCE_FORMULA, WITHOUT_VOTES).map((e) => [e.code, e.pos])).toEqual([
      ["F_ADDON_OFF", 18],
      ["F_ADDON_OFF", 50],
      ["F_ADDON_OFF", 63],
    ]);
    expect(run("crit.arch", { "crit.arch": 21.25 })).toBe(21.25);
    expect(compileFormula("judge", WITHOUT_VOTES).ok).toBe(true);
  });
});

describe("roundHalfAway (design doc 2.7)", () => {
  it("rounds through the 15-digit decimal form and never returns -0", () => {
    expect(roundHalfAway(80.99038105676658, 2)).toBe(80.99);
    expect(roundHalfAway(0.5, 0)).toBe(1);
    expect(roundHalfAway(0.49999999999999994, 0)).toBe(1);
    expect(roundHalfAway(0.03 * 7.5, 2)).toBe(0.23);
    expect(roundHalfAway(1e-7, 2)).toBe(0);
    expect(roundHalfAway(1.5e21, 0)).toBe(1.5e21);
    expect(roundHalfAway(Infinity, 2)).toBe(Infinity);
    expect(Object.is(roundHalfAway(-0.001, 2), 0)).toBe(true);
    expect(Object.is(roundHalfAway(-0, 2), 0)).toBe(true);
  });

  it("keeps values from 1e15 up as they are and wants 0-6 digits", () => {
    expect(roundHalfAway(1e303, 6)).toBe(1e303);
    expect(roundHalfAway(-Number.MAX_VALUE, 2)).toBe(-Number.MAX_VALUE);
    expect(roundHalfAway(2 ** 53 + 2, 2)).toBe(2 ** 53 + 2);
    for (const d of [-1, 7, 2.5]) expect(engineError(() => roundHalfAway(1, d)).code).toBe("E_INPUT");
  });
});
