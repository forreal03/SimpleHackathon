# CHANGELOG

npm 패키지 [`simple-hackathon-ops-mcp`](https://www.npmjs.com/package/simple-hackathon-ops-mcp)의 버전별 변경 기록입니다. 버전마다 "설정 영향"을 적습니다(SPEC 18.4의 7번, REL-3). 값은 셋 가운데 하나입니다.

- **없음**: 기존 설정을 그대로 씁니다.
- **자동 변환**: 키트가 기존 설정을 새 형식으로 바꿔 줍니다.
- **수동 조치**: 운영진이 설정을 직접 고쳐야 합니다. 무엇을 고칠지 그 절에 적습니다.

## 0.3.0 (출판 전)

설정 영향: 없음(지금까지 들어간 변경 기준입니다. 0.1.0 설정 변환(SPEC CFG-8)이 들어가면 다시 적습니다)

- 판정 엔진(core: 설정 검사, 점수, 순위, 상 배분)이 MCP 번들에 들어갑니다(SPEC 17 M2). 패키지는 그대로 런타임 의존성이 없는 파일 하나이고 core의 preset 파일 네 개가 `dist/presets/`에 함께 나갑니다.
- `event_get`을 더합니다. `events/<대회>/event.yaml`을 v2 설정(`schema: 2`)으로 읽어 검사 결과(규칙 ID, 경로, 문구)와 계산된 보기를 돌려줍니다. 보기에는 트랙·부문마다 리프 기준의 실효 비중과 만점, 최종 점수 식이나 가중합, 동점 규칙, 부문 규칙, 일정 타임라인, 켠 add-on이 있습니다. 읽기 전용이고 GitHub을 부르지 않습니다.
- `event_plan`을 더합니다. 설정 파일을 새 revision으로 반영하는 계획을 만들고 반영본과의 차이를 JSON Patch로 보여 줍니다. 검사 오류가 있으면 계획을 만들지 않습니다. `sample`에 팀, 심사위원별 원점수, 득표를 주면 새 설정으로 팀별 점수·순위·상을 계산하고 반영본 설정과 비교해 달라진 팀을 보여 줍니다. 표본의 팀·심사위원은 id로만 받고 이메일은 받지 않습니다.
- `plan_apply`를 더합니다. `event_plan`의 계획을 0.2.0과 같은 승인 흐름(elicitation, 확인 코드 5회 제한, 감사 기록, 15분 만료, 그사이 파일이나 반영본이 바뀌면 거절)으로 적용합니다. 대회 시트와 참가자 사이트가 생기기 전까지 반영본은 대회 폴더의 `applied/_config.json`과 `applied/event.json`이고 둘을 같은 revision으로 씁니다. 0.2.0 도구의 계획은 지금처럼 각자의 적용 도구로 적용합니다.
- 0.1.0 형식의 `event.yaml`은 0.2.0 GitHub 도구가 그대로 읽습니다. `event_get`·`event_plan`은 그 파일을 읽지 않고 형식이 다르다는 진단(`V010_FORMAT`) 하나만 돌려줍니다.
- `audit_query`가 대회 폴더의 감사 기록만 읽어 v2 설정 대회에서도 동작합니다.
- 도구가 36개가 됩니다. 0.2.0의 33개는 이름과 인자가 그대로입니다. 출판 전에 SPEC 12.4대로 기본 도구를 20개 이하로 합칩니다.
- 점수 식이 SPEC 7.3의 규칙을 따릅니다(SPEC 7.6 #1–#4). `^`는 지수로 0부터 4까지의 정수만 받고 `a^2^2`나 괄호 없는 `-a^2`는 오류이며, 이름은 영문 소문자로 세 마디(`screening.crit.idea`)까지 쓰고 함수 인자는 16개까지입니다. 기준 key도 영문 소문자로 시작해야 합니다(V3). 0으로 나누기와 음수의 제곱근은 지금처럼 0으로 계산하지만 이제 시뮬레이션의 팀 경고에 `DIV0: 최종 점수 식에서 …($.b.a[1])`처럼 코드와 식 안의 위치가 남습니다. 반올림은 부동소수 오차를 15자리로 정리한 뒤 하므로 `round(0.03 * 7.5, 2)`가 0.22가 아니라 0.23입니다. 식 오류에는 코드(`F_POW_CHAIN` 등)가 붙고 오타에는 가까운 이름을 제안합니다("jduge" → "judge").
- 조건과 부문이 SPEC 7.1을 따릅니다(SPEC 7.6 #5–#7). 정규식 조건 `matches`는 없앴고 설정에 남아 있으면 V24 오류입니다. 질문의 `pattern`·`regex`도 V24 오류이고 형식 검사는 text 질문의 `format`(`digits`, `alnum`, `email`, `url`, `github_login`)으로 합니다. 조건은 true·false 값과 Google 계정 도메인 `hosted_domain`을 읽고 `domain_in`은 하위 도메인까지 맞습니다(`kim@cs.example.ac.kr`은 `example.ac.kr`에 맞음). 조건은 중첩 16단계, 조건 100개, 목록 200개, 글자 값 200자까지 적을 수 있습니다. 부문의 `team_rule`에 `no_member`, `{ at_least: k }`, `{ at_most: k }`, `{ ratio: x }`, `{ pick: { by, order } }`를 더하고 트랙에 `division_as_of`(기본 `team_lock`)와 `unit`(기본 `team`)을 더합니다. 팀원이 없는 팀은 어떤 규칙도 만족하지 않습니다. 공개 `event.json`의 부문 규칙 키는 `teamRule`에서 `team_rule`로 바뀝니다.
- 검사 규칙 V16, V21, V23을 더합니다(SPEC 6.4). V16은 `pick`이 single·number·date가 아닌 질문을 읽으면 오류, 트랙의 마지막 부문이 모든 팀을 받지 않으면 경고, 부문을 팀 잠금 때 고정하는데 잠금 시각이 없으면 정보를 냅니다. V21은 주민등록번호를 받는 것으로 보이는 질문을 오류로, 여권번호 같은 다른 고유식별정보를 경고로 알립니다. V23은 공개 `event.json`에 이메일이나 비밀 모양 문자열이 있으면 오류를 냅니다(공개 문의처 `site.contact`는 예외). 조건에 메일 주소를 적은 것은 지금까지 V15 경고였고 이제 V23 오류입니다. 예제 `company-internal`은 마지막 부문(정직원)을 조건 없이 두고 부문을 첫 최종 제출 때 고정합니다.
- 트랙의 `division_mode` 기본값이 `declared`에서 `auto`로 바뀝니다(SPEC 19.4 Q15 ①). 팀이 부문을 고르지 않고 키트가 트랙의 부문 목록에서 위부터 처음 맞는 부문을 줍니다. 팀이 고르게 하려면 트랙에 `division_mode: declared`를 적습니다.
- `university-students` preset은 학적 질문만 두고 "휴학생은 신청할 수 없습니다" 규칙을 뺍니다(SPEC 19.4 Q15 ⑨). 재학생만 받으려면 profile의 `intake.eligibility`에 규칙을 적습니다. 예제 `reference-2track`은 profile에 이 규칙을 옮겨 지금처럼 휴학생을 막습니다. 아래 층이 위 층의 자격 규칙을 목록으로 통째로 바꾸면 사라지는 규칙의 수를 V13 정보(`ELIGIBILITY_REPLACED`)로 알립니다.
- 개인정보 고지 블록이 생깁니다(SPEC 6.2, V7). `privacy`에 `purpose`(목적), `items`(수집 항목), `retention: { days_after_event, winners_days }`(보유기간), `refusal`(거부 시 불이익), `contact`(문의처)를 적고 대회 설정(kind event)에 하나라도 빠지면 V7 오류입니다. 신청서 질문의 key와 로그인 이메일(`email`)이 모두 `items`에 있어야 합니다. 1차 형식의 `privacy.retention_days`는 없어졌습니다. 고지는 공개 `event.json`의 `privacy`에 실리고 `privacy.contact`는 `site.contact`처럼 메일 주소를 적을 수 있는 공개 문의처입니다(V23 예외). 두 예제의 profile에 고지 블록을 넣었습니다.
- 사이트 이미지(`site.logo`)를 검사합니다(V22). 그 값을 적은 설정 파일의 폴더 기준 상대 경로나 `data:image/` 값은 크기를 재서 1 MB를 넘으면 오류, 300 KB를 넘으면 경고를 내고 `https://` 이미지는 크기를 잴 수 없다고 경고합니다. 그 밖의 scheme, `/`로 시작하는 경로, `..`는 SCHEMA 오류입니다. 예제 `reference-2track`에 가짜 로고 `profiles/assets/logo.svg`를 더했습니다.
- MCP resource 세 개를 더합니다(SPEC 12.1, CFG-1). `hackathon://schema/event`는 설정 파일 한 장(profile·event 층)의 JSON Schema(2020-12)이고 편집기 자동완성에 쓸 수 있습니다. `hackathon://formula/reference`는 점수 식의 문법, 한도, 함수, 변수, 경고·오류 코드, 예시입니다. `hackathon://config/current/<대회 id>`는 그 대회의 반영본 설정(없으면 설정 파일을 해석한 값과 검사 수)입니다. 모두 읽기 전용이고 GitHub을 부르지 않습니다.
- 시뮬레이션의 미채점 팀과 상 경계 동점은 core 1차 구현대로 처리하고(미채점 팀은 0점으로 순위에 듦, 경계 동점은 공동 수상) 결과의 `engine_notes`에 그 사실을 적습니다. SPEC 19.4 Q15의 결정에 따라 바뀔 수 있습니다.

## 0.2.0 (2026-12-01)

설정 영향: 없음

- npm 패키지가 런타임 의존성이 없는 파일 하나(`dist/index.js`)가 됩니다(M1, D1). `npx`가 처음 받는 양이 패키지 145개(7.30 MiB)에서 tarball 하나(약 417 KB)로 줄고 풀어 놓은 크기는 55.3 MiB에서 1.6 MB로 줄어듭니다.
- 번들에 들어간 라이브러리의 라이선스 전문(`THIRD_PARTY_LICENSES`)과 CycloneDX SBOM(`dist/sbom.cdx.json`)을 함께 냅니다.
- source map(`.js.map`, 0.1.0에는 29개)을 싣지 않습니다. 오류의 stack trace는 `dist/index.js`의 압축된 위치를 가리키고 함수 이름은 남습니다(SPEC 13.3).
- 도구가 33개가 됩니다. 0.1.0의 도구 32개는 이름과 인자가 그대로이고 바뀐 동작은 아래에 적었습니다.
- 읽기 전용 현황 도구 `status_report`를 더합니다. 명단 없이 GitHub만 읽어 팀별 구성원과 조장의 repo 권한, 잠금 상태, 앱, 멘토·심사위원, 최근 계획과 할 일을 한 번에 보여 주고 `html: true`면 대회 폴더에 `status.html`을 씁니다.
- `repos_visibility_plan`이 public 전환 전에 기본 브랜치만이 아니라 모든 브랜치(최대 50개)에서 비밀 파일을 찾습니다. 브랜치가 50개를 넘거나 파일 목록이 잘리면 경고합니다.
- `teams_plan`과 `repos_plan`이 GitHub 아이디 없이 이메일만 낸 조장을 경고합니다. 0.1.0은 이런 조장에게 maintainer 역할과 repo 권한을 주지 않으면서 알리지 않았습니다.
- 적용에는 사람의 승인이 필요합니다(SPEC 12.2). 0.1.0은 계획 결과에 확인 코드를 실어 보내 모델이 사람에게 묻지 않고 적용 툴을 부를 수 있었습니다. 이제 클라이언트가 MCP elicitation을 지원하면 계획 결과에 `confirm_code`를 싣지 않고 적용 단계에서 서버가 승인 창을 사람에게 직접 띄웁니다. 거절하거나 창을 닫으면 아무것도 바꾸지 않습니다. 지원하지 않는 클라이언트는 0.1.0처럼 확인 코드로 적용하고 결과에 `approval: "confirm_code_unverified"`가, 감사 기록에 `<계획 종류>:approve` 행이 남습니다.
- 확인 코드로 적용할 때 한 계획에 틀린 코드가 5번 들어오면 그 계획은 무효가 되고 감사 기록에 `invalidated`가 남습니다(SPEC 12.2). 0.1.0은 시도 횟수에 제한이 없었습니다. 계획을 새로 만들면 다시 적용할 수 있습니다.
- 0.1.0 사용자 안내: 도구 이름은 그대로입니다. `*_apply` 툴의 `confirm_code`는 필수에서 선택으로 바뀌었고(elicitation을 지원하는 클라이언트에서는 주지 않음), `repos_freeze`·`team_move_member`·`event_close`는 `plan_id`만으로도 적용 단계를 부를 수 있습니다. 적용할 수 있는 툴에는 `_meta`의 `anthropic/requiresUserInteraction` 표시가 붙습니다.
- `schedule_set`이 마감을 끄거나 지우거나 앞당기면 바로 쓰지 않고 계획(`plan_id`)을 돌려줍니다. 사람이 승인한 뒤 `plan_id`(elicitation이 없으면 `confirm_code`도)로 다시 불러야 `event.yaml`에 저장됩니다. 새 선택 인자 `plan_id`, `confirm_code`가 생겼고 마감을 미루거나 새로 정하는 변경, 준비 기간과 시작 시각은 0.1.0처럼 바로 씁니다.
- `repos_visibility_plan`이 마감을 알 수 없는 트랙을 마감 전으로 봅니다(SPEC GH-6). 0.1.0은 마감 판정이 꺼져 있거나 `freeze_at`이 없는 트랙의 repo를 언제든 public으로 바꾸고 다른 트랙이 아직 진행 중인지도 보지 않았습니다. 이제 그런 repo는 private으로 남기고, 그런 트랙이 하나라도 있으면 다른 트랙의 public 전환도 거절합니다. 마감 판정을 끈 트랙이 있는 대회는 공개할 때 `allow_while_running: true`를 주거나 `schedule_set`으로 마감을 다시 정해야 합니다. `event.yaml`을 고칠 필요는 없습니다.
- `repos_freeze`가 설치된 GitHub App 목록을 읽지 못하면(권한 부족, 네트워크 오류, rate limit) 계획 경고에 "Could not check installed apps"와 그 이유를 남깁니다. 0.1.0은 이 실패를 조용히 넘겨 잠근 뒤에도 쓸 수 있는 앱이 없는 것처럼 보였습니다. `archive: true`면 모든 앱이 막히므로 확인하지 않습니다.
- `app_requests_ingest`가 날짜(`date`)를 읽을 수 없는 메일을 `rejected`에 이유와 함께 넣고 건너뜁니다. 0.1.0은 그런 메일이 하나라도 있으면 호출 전체가 오류로 끝났습니다.
- 바깥에서 들어온 글이 도구 결과에 실릴 때 제어 문자와 양방향 문자를 지우고 길이를 줄입니다(SPEC 12.3, MCP-8). 0.1.0은 브랜치 이름, 파일 경로, 팀 이름에만 이렇게 했습니다. 이제 공개 신청 폼에서 온 참가자 이름(40자)과 팀 번호·트랙 값, 가린 이메일, 거절한 메일 제목, 앱 설치 요청의 앱 이름, GitHub App 이름, 시트의 제목·탭·열 이름도 같은 처리를 거칩니다. 이름이 40자를 넘으면 결과에서 잘려 보입니다.
- 서버가 알리는 버전을 `package.json`에서 읽습니다. 0.1.0까지는 코드에 적힌 숫자였습니다.
- 저장소 이름이 `SimpleHackathon`으로 바뀌어 패키지의 저장소·이슈 링크가 새 주소를 가리킵니다.

## 0.1.0 (2026-11-09)

설정 영향: 없음(첫 판)

- 처음 공개한 판입니다. 대회용 GitHub org를 운영하는 MCP 서버이고 도구는 32개입니다.
