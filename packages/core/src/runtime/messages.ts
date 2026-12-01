// Korean message templates for staff (design doc 0.1 #5): formula compile errors, AST issues, formula
// warnings and EngineError reasons. Data only — budget.test.ts checks that this file holds no code.
// `{name}` placeholders are filled by fmt() in util.ts.

// Shared by FORMULA_ERRORS and AST_ISSUES as plain constants, so a bundle that uses neither (rules) drops both.
const F_ARITY = '"{f}" 함수는 인자를 {want} 받습니다(지금 {n}개).';
const F_ROUND_DIGITS = '"round" 함수의 두 번째 인자(자릿수)는 0~6 사이의 정수로 적어야 합니다.';
const F_NODE_LIMIT = "식이 너무 복잡합니다. 노드는 200개까지 쓸 수 있습니다.";
const F_DEPTH_LIMIT = "식이 너무 깊게 중첩되어 있습니다. 32단계까지 쓸 수 있습니다.";

/** compileFormula errors (design doc 2.8), by code. A code with two wordings has a second key with a suffix (F_PAREN_CLOSE). */
export const FORMULA_ERRORS = {
  F_EMPTY: "식이 비어 있습니다.",
  F_TOO_LONG: "식이 너무 깁니다. 500자까지 쓸 수 있습니다(지금 {n}자).",
  F_CHAR: '쓸 수 없는 문자 "{ch}"입니다.{hint}',
  F_NUMBER: "숫자 형식이 올바르지 않습니다. {detail}",
  F_NUMBER_LIMIT: "숫자는 절댓값 1000000000 이하만 쓸 수 있습니다.",
  F_NAME_CASE: '이름은 영문 소문자로 적습니다: "{run}".{hint}',
  F_NAME_SEGMENTS: '이름은 점(.)으로 이은 세 마디까지, 100자까지 쓸 수 있고 점 앞뒤에는 이름이 와야 합니다: "{run}"',
  F_FORBIDDEN_NAME: '쓸 수 없는 이름 "{seg}"입니다. __로 시작하는 이름과 constructor, prototype은 쓸 수 없습니다.',
  F_RESERVED: '"{word}" 앞에 값이 와야 합니다. and, or, not은 예약어라 이름으로 쓸 수 없습니다.',
  F_UNKNOWN_FUNCTION: '알 수 없는 함수 "{name}"입니다.{hint} 쓸 수 있는 함수: {list}',
  F_UNKNOWN_NAME: '"{name}"는 쓸 수 없는 변수입니다.{hint}',
  F_ADDON_OFF: '"{name}"는 인기투표 add-on(popular_vote)이 켜져 있을 때만 쓸 수 있습니다.',
  F_ARITY,
  F_ARG_LIMIT: "함수 인자는 16개까지 쓸 수 있습니다.",
  F_ROUND_DIGITS,
  F_EXPONENT: "거듭제곱(^)의 지수는 0, 1, 2, 3, 4 중 하나를 숫자로 바로 적어야 합니다. 제곱근은 sqrt(x)를 쓰세요.",
  F_POW_CHAIN: "거듭제곱(^)은 이어 쓸 수 없습니다. (a^2)^2처럼 괄호로 묶어 주세요.",
  F_NEG_POW: "괄호 없이 -a^b를 쓸 수 없습니다. -(a^b) 또는 (-a)^b로 적어 주세요.",
  F_CMP_CHAIN: "비교 연산자는 한 번에 하나만 쓸 수 있습니다. 괄호로 묶어 주세요.",
  F_NOT_PLACEMENT: '"not"은 이 자리에 바로 쓸 수 없습니다. (not ...)처럼 괄호로 묶어 주세요.',
  F_PAREN: "괄호가 닫히지 않았습니다.",
  F_PAREN_CLOSE: "여는 괄호 없이 닫는 괄호가 나왔습니다.",
  F_COMMA: "쉼표(,)는 함수 인자 사이에만 쓸 수 있습니다.",
  F_COMMA_MISSING: '"{tok}" 앞에 쉼표(,)나 연산자가 빠졌습니다.',
  F_EXPECTED_VALUE: "식이 끝나기 전에 값(숫자, 변수, 함수, 괄호)이 하나 더 와야 합니다.",
  F_EXPECTED_VALUE_TOK: '"{tok}" 앞에 값(숫자, 변수, 함수, 괄호)이 와야 합니다.{hint}',
  F_EXPECTED_OPERATOR: '"{tok}" 앞에 연산자(+, -, *, /, and, or 등)가 빠졌습니다.',
  F_NODE_LIMIT,
  F_DEPTH_LIMIT,
  F_INTERNAL: "수식을 해석하지 못했습니다(키트 버그). 이슈로 알려 주세요.",
} as const;

/** Hints appended to some formula errors. */
export const FORMULA_HINTS = {
  "=": " 같은지 비교할 때는 ==를 씁니다.",
  "!": " 부정은 not, 다른지 비교할 때는 !=를 씁니다.",
  "&": " 그리고는 and를 씁니다.",
  "|": " 또는은 or를 씁니다.",
  "%": " 나머지 연산은 없습니다.",
  pow: " 거듭제곱은 ^로 적습니다.",
  call: " 함수는 {name}(...)처럼 괄호와 함께 씁니다.",
  suggest: ' "{name}"을(를) 쓰려고 했나요?',
  list: " 쓸 수 있는 변수: {list}",
  dot: "소수점 뒤에 숫자가 있어야 합니다.",
  lead: "0.5처럼 소수점 앞에 0을 적습니다.",
  glued: "숫자 바로 뒤에 글자를 붙일 수 없습니다.",
  twice: "소수점은 한 번만 씁니다.",
} as const;

/** validateAst issues (design doc 2.5). */
export const AST_ISSUES = {
  A_NOT_NODE: "노드가 아닌 값입니다: {value}",
  A_KEYS: "노드의 키가 올바르지 않습니다: {value}",
  A_KIND: "알 수 없는 노드 종류 {value}입니다.",
  A_NUMBER: "숫자 노드의 값은 절댓값 1000000000 이하의 유한한 수여야 합니다: {value}",
  A_NAME: "올바르지 않은 변수 이름입니다: {value}",
  A_VAR_NOT_ALLOWED: "{value}는 쓸 수 없는 변수입니다.",
  A_OP: "알 수 없는 연산자 {value}입니다.",
  A_EXPONENT: "거듭제곱(^)의 지수는 0부터 4까지의 정수를 담은 숫자 노드여야 합니다.",
  A_FUNC: "알 수 없는 함수 {value}입니다.",
  A_ARGS: "함수의 인자 목록은 16개 이하의 배열이어야 합니다.",
  A_ARITY: F_ARITY,
  A_ROUND_DIGITS: F_ROUND_DIGITS,
  A_NODE_LIMIT: F_NODE_LIMIT,
  A_DEPTH_LIMIT: F_DEPTH_LIMIT,
} as const;

/** What a numeric fault in evaluate means (design doc 2.6, 6.8). */
export const FORMULA_WARNINGS = {
  DIV0: "0으로 나누는 계산이 있어 0으로 처리했습니다",
  SQRT_NEG: "음수의 제곱근을 계산하려 해 0으로 처리했습니다",
  NONFINITE: "값이 너무 커지거나 정의되지 않아 0으로 처리했습니다",
} as const;

/** Reasons EngineError carries in its detail (design doc 1.4). */
export const ENGINE_MESSAGES = {
  AST_INVALID: "수식 AST가 올바르지 않아 계산하지 않았습니다.",
  VAR_MISSING: '수식 변수 "{name}"의 값이 없습니다.',
  ROUND_DIGITS: "반올림 자릿수는 0부터 6까지의 정수여야 합니다.",
  COND_MALFORMED: "조건 형식이 올바르지 않습니다. {}이나 all, any, not 하나, 또는 field와 연산자(eq, ne, in, nin, gt, gte, lt, lte, exists, domain_in) 하나로 적어야 합니다.",
  COND_LIMIT: "조건이 한도를 넘습니다. 중첩은 16단계, 조건은 100개, 목록은 200개, 글자 값은 200자까지입니다.",
  TEAM_RULE: "팀 규칙(team_rule)이 올바르지 않습니다.",
  DIVISION_MODE: "부문 판정 방식(division_mode)은 auto나 declared여야 합니다.",
  DIVISION_UNDEFINED: '트랙이 여는 부문 "{id}"의 정의가 divisions에 없습니다.',
  MEMBERS: "팀원 목록은 50명 이하의 배열이어야 합니다.",
  MEMBER_ID: "팀원 id가 규칙에 맞지 않거나 두 번 나옵니다. 영문자·숫자로 시작하는 64자 이하의 영문자·숫자·_·-여야 합니다.",
  INDIVIDUAL_MEMBERS: "개인 트랙(unit: individual)의 판정에는 팀원이 정확히 한 명이어야 합니다.",
  OVERRIDE_REASON: "부문 덮어쓰기에는 1자부터 500자까지의 사유가 있어야 합니다.",
  FORMAT_PRESET: "알 수 없는 형식 프리셋입니다.",
  ISO: "시각은 YYYY-MM-DDTHH:mm:ss+09:00 꼴로 날짜, 시각, UTC 오프셋(또는 Z)을 붙여 적어야 합니다.",
  TRACK_UNKNOWN: '모르는 트랙 "{id}"입니다.',
  APPLICATION_INPUT: "신청 입력의 모양이 올바르지 않습니다. answers와 accepted는 객체이고 질문 수보다 20개 넘게 많은 키를 받지 않습니다.",
  CONFIG_SHAPE: "_config의 {path} 값이 올바르지 않습니다.",
} as const;
