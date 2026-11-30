// The formula language as data for hackathon://formula/reference (design doc 2.12, SPEC 12.1).
// Grammar, limits, functions and warning texts come from the engine's own tables, so the reference
// cannot drift from what the parser accepts.
import { FUNCTIONS, LIMITS } from "../runtime/formula/ast.js";
import { FORMULA_WARNINGS } from "../runtime/messages.js";
import type { FuncName } from "../runtime/types.js";

/** SPEC 7.3's grammar, lowest precedence first. */
export const FORMULA_GRAMMAR = `formula := expr
expr    := or
or      := and ( "or" and )*
and     := not ( "and" not )*
not     := "not" not | cmp
cmp     := add ( CMP add )?                 # a < b < c is an error
CMP     := "<" | "<=" | ">" | ">=" | "==" | "!="
add     := mul ( ( "+" | "-" ) mul )*
mul     := unary ( ( "*" | "/" ) unary )*
unary   := "-" unary | pow                  # -a^2 without brackets is an error
pow     := primary ( "^" EXP )?             # no chaining: a^2^2 is an error
EXP     := "0" | "1" | "2" | "3" | "4"
primary := NUMBER | NAME | FUNC "(" expr ( "," expr )* ")" | "(" expr ")"
FUNC    := min | max | sum | avg | abs | sqrt | round | floor | ceil | clamp | if
NAME    := IDENT ( "." IDENT ){0,2}
IDENT   := [a-z_][a-z0-9_]*
NUMBER  := [0-9]+ ( "." [0-9]+ )?`;

const FUNCTION_TEXT: Record<FuncName, string> = {
  min: "가장 작은 값",
  max: "가장 큰 값",
  sum: "합",
  avg: "평균",
  abs: "절댓값",
  sqrt: "제곱근(음수면 0과 SQRT_NEG 경고)",
  round: "round(x, d): 소수 d자리(0~6, 기본 0)로 0에서 먼 쪽 반올림",
  floor: "내림",
  ceil: "올림",
  clamp: "clamp(x, lo, hi): lo와 hi 사이로 자름",
  if: "if(c, a, b): c가 0이 아니면 a, 아니면 b. 고르지 않은 쪽은 계산하지 않음",
};

/** Error codes of the parser and name checks, with what each means (design doc 2.8). */
const ERRORS: Record<string, string> = {
  F_EMPTY: "식이 비어 있음",
  F_TOO_LONG: `식이 ${LIMITS.length}자를 넘음`,
  F_CHAR: "쓸 수 없는 글자",
  F_NUMBER: "숫자 모양이 틀림(지수 표기, 16진, 선행 . 없음)",
  F_NUMBER_LIMIT: `숫자의 절댓값이 ${LIMITS.number}을 넘음`,
  F_NAME_SEGMENTS: "이름이 세 마디를 넘음",
  F_NAME_CASE: "이름에 대문자가 있음",
  F_FORBIDDEN_NAME: "쓸 수 없는 이름(__…, constructor, prototype)",
  F_RESERVED: "예약어(and, or, not)를 이름으로 씀",
  F_UNKNOWN_NAME: "알 수 없는 이름(가까운 이름을 제안)",
  F_ADDON_OFF: "꺼진 add-on의 변수",
  F_UNKNOWN_FUNCTION: "알 수 없는 함수",
  F_ARITY: "함수 인자 수가 틀림",
  F_ARG_LIMIT: `함수 인자가 ${LIMITS.args}개를 넘음`,
  F_ROUND_DIGITS: `round의 자릿수가 0~${LIMITS.roundDigits}의 정수 리터럴이 아님`,
  F_EXPONENT: `^의 지수가 0~${LIMITS.exponent}의 정수 리터럴이 아님`,
  F_POW_CHAIN: "^를 이어 씀(a^2^2)",
  F_NEG_POW: "괄호 없는 -a^b",
  F_CMP_CHAIN: "비교를 이어 씀(a < b < c)",
  F_NOT_PLACEMENT: "not을 비교나 산술 안에 씀",
  F_PAREN: "여는 괄호가 닫히지 않음",
  F_PAREN_CLOSE: "짝이 없는 닫는 괄호",
  F_COMMA: "쉼표 위치가 틀림",
  F_COMMA_MISSING: "인자 사이에 쉼표가 없음",
  F_EXPECTED_VALUE: "값이 와야 할 자리",
  F_EXPECTED_VALUE_TOK: "값 대신 다른 기호가 옴",
  F_EXPECTED_OPERATOR: "연산자가 와야 할 자리",
  F_DEPTH_LIMIT: `중첩이 ${LIMITS.depth}단계를 넘음`,
  F_NODE_LIMIT: `식의 노드가 ${LIMITS.nodes}개를 넘음`,
};

export interface FormulaReference {
  grammar: string;
  limits: typeof LIMITS;
  functions: { name: FuncName; arity: [number, number | null]; description: string }[];
  variables: { pattern: string; when: string; description: string }[];
  warnings: { code: string; message: string }[];
  errors: { code: string; message: string }[];
  examples: { source: string; description: string }[];
}

/** What hackathon://formula/reference serves. Deterministic. */
export function formulaReference(): FormulaReference {
  return {
    grammar: FORMULA_GRAMMAR,
    limits: LIMITS,
    functions: (Object.keys(FUNCTIONS) as FuncName[]).map((name) => {
      const { min, max } = FUNCTIONS[name];
      return { name, arity: [min, max === Infinity ? null : max], description: FUNCTION_TEXT[name] };
    }),
    variables: [
      { pattern: "judge", when: "항상", description: "팀의 심사 점수(집계한 심사위원 총점)" },
      { pattern: "judges", when: "항상", description: "집계된 심사위원 수" },
      { pattern: "max_total", when: "항상", description: "심사 총점의 만점" },
      { pattern: "crit.<key>", when: "항상", description: "기준 하나의 팀 점수(심사위원 평균)" },
      { pattern: "critmax.<key>", when: "항상", description: "기준 하나의 만점" },
      { pattern: "votes, total_votes, avg_votes, max_votes, team_count", when: "popular_vote add-on", description: "팀 득표와 순위 묶음의 득표 통계" },
      { pattern: "popular", when: "popular_vote add-on", description: "득표를 0~100으로 맞춘 값(share_of_max 또는 capped_sqrt)" },
    ],
    warnings: (["DIV0", "SQRT_NEG", "NONFINITE"] as const).map((code) => ({ code, message: FORMULA_WARNINGS[code] })),
    errors: Object.entries(ERRORS).map(([code, message]) => ({ code, message })),
    examples: [
      { source: "0.85 * judge + if(avg_votes > 0, 15 * sqrt(min(1, votes / (2 * avg_votes))), 0)", description: "심사 85 : 인기투표 15. 투표가 없는 묶음의 0 분모를 if로 가드(SPEC 부록 C)" },
      { source: "judge / max_total * 100", description: "만점이 다른 루브릭을 100점 척도로 맞춤(V18)" },
      { source: "round(0.7 * judge + 0.3 * crit.done, 2)", description: "기준 하나에 가중을 더 주고 소수 둘째 자리로 반올림" },
    ],
  };
}
