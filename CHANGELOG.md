# CHANGELOG

npm 패키지 [`simple-hackathon-ops-mcp`](https://www.npmjs.com/package/simple-hackathon-ops-mcp)의 버전별 변경 기록입니다. 버전마다 "설정 영향"을 적습니다(SPEC 18.4의 7번, REL-3). 값은 셋 가운데 하나입니다.

- **없음**: 기존 설정을 그대로 씁니다.
- **자동 변환**: 키트가 기존 설정을 새 형식으로 바꿔 줍니다.
- **수동 조치**: 운영진이 설정을 직접 고쳐야 합니다. 무엇을 고칠지 그 절에 적습니다.

## 0.4.1 (2026-12-07)

설정 영향: 없음

0.4.0에서 올릴 때는 MCP 등록의 고정 버전만 `simple-hackathon-ops-mcp@0.4.1`로 바꿉니다(`claude mcp add`의 `npx -y simple-hackathon-ops-mcp@0.4.1`, Claude Desktop 설정의 `args`). 0.3.0에서 올리면 아래 0.4.0 절의 수동 조치를 함께 합니다.

- 0.4.0을 MCP 클라이언트 설정대로 `npx -y simple-hackathon-ops-mcp@0.4.0`으로 인자 없이 띄우면 MCP 서버 대신 CLI가 "명령이 없습니다."와 사용법을 찍고 끝났습니다. 두 bin(`simple-hackathon-ops-mcp`, `simple-hackathon`)이 같은 `dist/index.js`를 가리키면 npx는 레지스트리에 정렬되어 저장된 첫 키 `simple-hackathon`을 고르고 서버는 그 이름으로 띄우면 CLI로 동작하기 때문입니다. 이제 `simple-hackathon` bin은 `dist/index.js`를 불러오기만 하는 `dist/cli.js`를 가리키고 npx는 패키지 이름과 같은 bin으로 서버를 띄웁니다(SPEC 18.1). 0.4.0에서도 `npx -y -p simple-hackathon-ops-mcp@0.4.0 simple-hackathon-ops-mcp`처럼 bin 이름을 적으면 서버가 뜨고 CLI 명령(`check`, `build`, `migrate`, `export --dev`)은 그대로 됩니다. npm의 0.4.0에는 "npx without arguments starts the CLI instead of the MCP server. Use 0.4.1 or later."라는 deprecate 경고가 붙어 있습니다.
- 출판 전 확인이 이 길을 봅니다. `check-package`가 bin 키의 두 순서 모두에서 npx가 서버 bin을 고르는지 보고 `npm run smoke:e2e`가 tarball을 레지스트리의 bin 순서로 `npx -y`에 넘겨 인자 없이 띄운 서버(도구 16개)와 CLI를 확인합니다. 둘 다 `release:check`에 들어 있습니다.
- tarball에 `dist/cli.js`가 더해져 파일이 35개입니다. 백엔드 파일 가운데 `Build.gs`는 키트 버전을 담고 있어 0.4.1로 바뀌고 `Core.gs`, `Rules.gs`, `appsscript.json`은 0.4.0과 같습니다.

## 0.4.0 (2026-12-07)

설정 영향: 수동 조치

기존 신청 사이트를 운영 중이면 질문과 모집 기간을 대회 설정의 `intake`와 `schedule.recruit`로 옮겨 새 사이트와 범용 백엔드를 배포합니다. 기존 신청 기록은 기존 시트에서 보관합니다.

0.3.0의 `roster` 칸(명단 시트나 CSV의 위치와 열 이름)은 0.4.0에서도 읽지만 검사가 경고(`ROSTER_DEPRECATED`)를 내고 0.5.0에서 없어집니다. 0.4.0의 `setup_wizard` action init이 만드는 새 대회에는 이 칸이 없습니다. 대회 시트(백엔드)에 묶인 대회는 시트의 `participants`·`teams` 탭에서 명단을 읽고 `roster`를 무시합니다. 옛 명단 시트와 새 시트는 열 이름과 내용이 달라 자동으로 옮기지 않습니다. 참가자는 새 사이트에서 신청해야 `participants` 탭에 들어갑니다. 팀 편성은 `decisions_plan`의 `teams` 결정이나 시트의 `teams` 탭에 다시 적은 뒤 `event.yaml`에서 `roster` 칸을 지웁니다. GitHub App에는 권한 `pages: write`를 더합니다(아래 항목).

`repo_activity`나 `apps_review_plan`을 쓰는 대회는 그 대회의 `event.yaml`에서 add-on `integrity_check`나 `apps_review`를 켭니다(`addons: { integrity_check: { enabled: true } }`). 0.4.0부터 두 도구는 켠 대회가 있을 때만 보입니다. 0.1.0 형식 `event.yaml`은 변환본에서 `integrity_check`가 켜지고 `app_policy`가 있으면 `apps_review`도 켜집니다.

설정 검사(V16)가 두 가지를 더 막습니다. 개인 단위 트랙(`unit: individual`)에 `team_size`를 `{ min: 1, max: 1 }`이 아닌 값으로 적었으면 오류이므로 `team_size`를 지우거나 `{ min: 1, max: 1 }`로 고칩니다. `team_size.max`는 50을 넘을 수 없습니다(D85). 부문 조건 `at_least`는 이제 그 부문을 여는 팀 트랙의 `team_size.max`(적지 않으면 10)와 견줍니다.

GitHub 쪽 설정과 달리 Google 쪽은 새로 하는 일입니다. 대회마다 대회 시트와 백엔드를 만들고(`event_init_plan`이나 `backend_plan` action create) 참가자 로그인 클라이언트 ID를 마법사에 넣습니다. 사람이 할 단계는 `google_preflight`와 [MCP README의 Google 백엔드 절](packages/mcp/README.md#3-google-백엔드와-참가자-로그인)에 있습니다.

M3에 앞서 코드를 정리했습니다. 이 정리만으로 사용자가 보는 동작은 바뀌지 않습니다. 0.3.0에 있던 도구의 이름, 입력 스키마, 출력 모양, `event.json`과 결과는 정리 전과 같습니다.

- 도구 설명(description)과 인자 설명을 줄였습니다(MCP-7). 줄인 사용법은 새 resource `hackathon://guide/tools`에 있고 서버 instructions가 그 resource를 가리킵니다.
- MCP 소스의 중복과 쓰지 않는 코드를 걷어 냈습니다. 번들은 조금 작아졌습니다.

M3(신청 시트 백엔드, 구글 자동 설치, 사이트)로 아래 항목이 바뀌었습니다. 기본 도구는 16개이고 add-on 도구를 켠 대회가 있으면 18개입니다.

- 참가자 사이트에서 대회 안내, 규칙, 개인정보 고지와 공지를 볼 수 있습니다. 로그인하면 신청서를 작성하고 모집 기간에 수정하거나 취소할 수 있습니다. 공개 데모는 예제 대회와 브라우저에 저장한 신청 내역을 씁니다.
- 설정에 `site.google_client_id`(참가자 로그인 클라이언트 ID, 공개 값)와 `intake.identity.hosted_domains`(Google Workspace 도메인 제한)를 적을 수 있습니다. 둘 다 선택 값이라 지금 설정은 그대로 통과합니다.
- 모든 신청서에 "만 14세 이상" 동의(`age_14_plus`)가 키트에서 들어갑니다(SPEC 15.1). 설정의 동의 key로 `age_14_plus`를 쓰면 V11 오류입니다.
- `event.json`의 `intake.identity`에 `hosted_domains: []`가 생겨 `config_hash`가 바뀝니다. 그래서 0.3.0에서 반영한 대회에 `event_plan`을 부르면 설정을 고치지 않았어도 이 한 칸의 차이가 계획에 나옵니다.
- add-on 도구 `repo_activity`(`integrity_check`)와 `apps_review_plan`(`apps_review`)은 작업 폴더의 어느 대회든 그 add-on을 켰을 때만 등록합니다(ADD-6). 켜거나 끄면 서버가 `notifications/tools/list_changed`를 보냅니다. 알림을 무시하는 클라이언트에서는 add-on을 켠 뒤 서버를 다시 띄웁니다.
- `decisions_plan`이 조직 공통 설정(개인정보 고지, 연락처, 로그인 도메인, 시간대)을 대회가 상속하는 작업 폴더의 profile에 씁니다(CFG-3). 그 profile을 쓰는 다른 대회를 함께 검사하고 하나라도 오류가 늘면 계획을 만들지 않습니다. 계획의 `info.layer`와 편집마다의 `layer`가 어느 파일에 쓰는지 알려 줍니다.
- npm 패키지에 범용 백엔드 파일이 함께 들어갑니다. `dist/backend/`(`Core.gs`, `Rules.gs`, `Build.gs`, `appsscript.json`)와 그 sha256 목록 `dist/SHA256SUMS`이고 `backend_plan`이 이 파일들을 목록과 맞춰 본 뒤에만 Apps Script에 넣습니다.
- 새 읽기 도구 `google_preflight`가 이 PC와 Google 계정으로 어느 Tier를 쓸지 알려 줍니다. Node와 npx, clasp 로그인, Apps Script API, Workspace 정책 차단을 보고 사람이 할 단계를 빈도·이유·바로가기와 함께 돌려줍니다. 정책에 막혔으면 Workspace 관리자에게 보낼 요청서 문안을 줍니다. clasp는 내려받지 않고 이미 받은 것만 봅니다.
- `setup_wizard`에 action `google`(인자 `event`)이 생겼습니다. 내 PC의 일회용 페이지에서 참가자 로그인 클라이언트 ID를 `config.json`과 그 대회 `event.yaml`의 `site.google_client_id`에 저장하고(다음 `event_plan`·`plan_apply`가 시트와 사이트에 반영) 시트 메뉴 "SimpleHackathon › 연결"이 보여 준 연결 코드를 넣으면 그 대회의 운영자 키가 키체인(또는 권한 0600 `secrets.env`)에 저장됩니다. 키는 대화와 도구 결과에 나오지 않습니다. 대회 폴더의 `binding.json`에는 웹 앱 주소, 스크립트 ID, 시트 ID, 운영자 id처럼 비밀이 아닌 값만 적습니다. `setup_status`는 대회마다 백엔드 바인딩과 운영자 키가 있는지 알려 줍니다.
- 새 계획 도구 `backend_plan`이 대회의 Google 백엔드를 만들고 올리고 되돌립니다. action `create`는 clasp로 대회 시트와 거기 묶인 Apps Script를 만들고 키트의 백엔드 코드를 넣은 뒤 버전을 만들어 웹 앱으로 배포하고 로그인 없이 health를 확인합니다(Tier 1). `tier: 0`이면 키트 템플릿 시트의 복사 링크와 사본의 편집기에서 웹 앱으로 배포하는 단계를 안내합니다. 템플릿은 키트 관리 계정의 공개 시트이고 릴리스마다 그 버전의 백엔드 코드로 갱신합니다. `upgrade`·`addons`는 같은 배포 ID를 새 버전으로 옮겨 웹 앱 주소를 지키고 권한이 늘면 다시 승인해야 한다고 경고합니다. `rollback`은 기록된 이전 버전으로 되돌립니다. 적용은 `plan_apply`가 하고 단계마다 `binding.json`에 적으므로 중간에 멈추면 같은 계획으로 이어 합니다. 이 키트 버전에 없는 add-on(예: `popular_vote`)을 켠 대회는 백엔드를 만들지 않습니다.
- `doctor`에 section `backend`가 생겼습니다. 백엔드의 health, 배포된 코드가 이 키트와 같은지(sha256), 빠진 권한, 다시 승인하라는 요구, 이 운영자의 키가 아직 통하는지를 알려 줍니다.
- 배포를 새 버전으로 옮긴 뒤 약 2분 동안은 옛 버전과 새 버전이 번갈아 답합니다. 그래서 `backend_plan`의 health 단계와 `doctor`(section backend)는 그동안 옛 코드의 답을 실패로 세지 않고 10초마다 다시 묻습니다. 계획 적용은 시작한 지 225초까지만 기다리고 그 뒤에는 아직 바뀌는 중이라고 알리며 `doctor`는 잠시 뒤 다시 확인하라고 안내합니다. 배포를 옮긴 시각은 `binding.json`의 `deployed_at`에 적습니다.
- 백엔드에 묶인 대회에서 `event_plan`과 `decisions_plan`의 반영은 대회 시트의 `_config`와 참가자 사이트의 `event.json`을 같은 revision으로 씁니다(CFG-6). 사이트 커밋이 실패하면 시트를 이전 revision으로 되돌리고 같은 계획으로 다시 적용하라고 알립니다. 운영자가 여럿이면 시트의 revision이 기준이라 다른 PC에서 반영한 뒤에도 계획이 맞게 나옵니다. 백엔드가 없는 대회는 지금처럼 대회 폴더의 `applied/`에만 씁니다.
- 새 계획 도구 `event_init_plan`이 대회를 한 번에 엽니다. 사이트 저장소(공개)와 GitHub Pages를 만들고 `backend_plan` create와 같은 단계로 백엔드를 만든 뒤 첫 설정을 시트와 사이트에 씁니다. 중간에 시트 메뉴 "SimpleHackathon › 연결" 승인과 `setup_wizard` action `google`의 코드 입력이 끼고 그 뒤 같은 계획을 다시 적용하면 남은 단계만 합니다. `from_event`로 지난 대회의 설정을 새 대회로 복사해 시작할 수 있습니다.
- 새 계획 도구 `notice_plan`이 사이트의 공지(`notices.json`)를 올리고 고치고 내립니다. 메일은 보내지 않습니다. action `draft`는 앞으로 남은 단계 전환(모집 시작, 모집 마감 3일 전, 일정 전날, 제출 마감 3일 전, 결과 발표)의 공지 초안과 올릴 시각을 돌려줍니다.
- `doctor`에 section `drift`가 생겼습니다. 설정 원본, 시트의 `_config`, 사이트의 `event.json`이 같은 revision인지 보고 어긋나면 고치는 방법을 알려 줍니다.
- GitHub App이 사이트 저장소의 Pages를 켜도록 권한 `pages: write`를 더했습니다. 이미 만든 App은 GitHub의 App 설정에서 이 권한을 더하고 org가 새 권한을 승인해야 합니다. `doctor`가 빠진 권한을 알려 줍니다.
- 백엔드에 묶인 대회의 명단은 대회 시트 하나입니다(BE-3). 팀·저장소 도구가 시트의 `participants`·`teams` 탭에서 명단을 읽고 신청을 취소했거나 대기·불합격인 사람은 넣지 않습니다. 시트가 없는 대회에서 시트가 필요한 호출은 `event_init_plan`을 가리키고 GitHub 일과 로컬 계획은 지금처럼 됩니다(SET-1).
- `participants_plan`에 action `status`가 생겼습니다. 이메일 목록으로 신청자의 선발 상태(합격, 대기, 불합격, 접수)를 한꺼번에 바꿉니다. 참가자는 사이트의 내 신청에서 봅니다(APP-5). 참가자가 신청을 고쳐도 선발 상태는 그대로입니다.
- `decisions_plan`의 팀·스태프 결정을 대회 시트의 `teams`·`staff` 탭에 씁니다. 결정한 팀으로 옮긴 사람은 원래 팀에서 빠집니다. 팀원은 이메일로 적어야 합니다. 스태프 역할은 심사위원, 멘토, 운영진뿐이고 운영자는 시트 메뉴 "운영자 추가"로만 더합니다. 시트가 없는 대회는 지금처럼 검사만 합니다. 계획에는 이메일 대신 그 해시만 남기므로 계획을 만든 뒤 서버를 다시 띄웠으면 계획을 새로 만듭니다.
- 클라이언트가 URL 모드 elicitation을 지원하면 `setup_wizard`의 페이지(GitHub, Google)를 클라이언트가 직접 엽니다. 결과의 `opened`가 `accepted`가 아니면 지금처럼 링크를 전합니다.
- 개발자 모드로 바꿀 때 `setup_wizard` action `mode`의 `export_to`나 CLI `simple-hackathon export --dev <폴더>`로 작업 폴더를 git 저장소용 폴더에 내보냅니다(MODE-2). `.gitignore`가 설정 원본만 추적하게 하고 `secrets.env`는 복사하지 않습니다.
- CLI `simple-hackathon`이 npm 패키지에 들어갑니다(SPEC 18.1). 따로 설치할 패키지는 없고 MCP 서버와 같은 실행 파일에 명령을 붙여 부릅니다(`npx -y simple-hackathon-ops-mcp@0.4.0 check <event.yaml>`, 설치했다면 `simple-hackathon check <event.yaml>`). 인자 없이 띄우면 지금처럼 MCP 서버입니다. 명령은 `check`, `build`, `migrate`, `export --dev`이고 0.1.0 설정을 옮기라는 `event_get`의 안내(`simple-hackathon migrate`)도 이제 npm 패키지만으로 따라 할 수 있습니다. 저장소에서 쓰던 `node packages/core/dist/cli.js`도 그대로 됩니다.
- CLI `check`에 `--json`이 생겨 진단과 개수를 JSON 하나로 찍습니다. `build`는 사이트 폴더를 `--site <dir>`로 받고 `--revision <n>`(기본 0)을 `event.json` 맨 앞에 적습니다. MCP가 사이트에 올리는 파일과 같은 모양입니다. 저장소에서만 쓰던 `build --out`은 `--site`로 바뀌었다는 인자 오류입니다. 진단 줄의 규칙 ID 칸은 10칸입니다(계약서 11.5).
- `setup_wizard` action init이 `roster` 칸 없이 대회를 만듭니다. 새 대회는 `ROSTER_DEPRECATED` 경고 없이 시작하고 결과의 `next`는 `event_init_plan`으로 사이트와 대회 시트를 만들어 명단을 받으라고 안내합니다. `roster` 칸이 없는 대회는 시트가 생기기 전에도 시트의 명단을 쓰는 대회로 봅니다. 그래서 명단을 읽는 호출(`doctor` section roster, `teams_plan`, `participants_plan`)만 `event_init_plan`을 가리키고 일정, org 점검, 현황은 그대로 됩니다.
- `status`가 `html: true`로 만드는 현황판(`status.html`)의 안내 문구를 해요체에서 합니다체로 바꿨습니다. 참가자 사이트와 같은 말투이고 뜻과 항목은 그대로입니다.

0.3.0부터 있던 버그를 고쳤습니다.

- `addons.github_ops`를 켜지 않은 대회(예제 `company-internal`처럼 GitHub 없이 운영하는 대회)에서 `event_get` section `schedule`이 "the GitHub tools need addons.github_ops" 오류를 냈습니다. 이제 그런 대회는 설정의 일정을 시간순(`timeline`)으로 보여 주고 저장소 마감이 없다고 알립니다.
- `status`를 section 없이 부르면(`html: true` 포함) 늘 `limit does not apply to status without section.` 오류가 났고 section `teams`와 `github`도 같은 오류로 실패했습니다. section `audit`만 동작했습니다. 그래서 "지금 상황 어때?" 같은 현황 질문과 현황판이 동작하지 않았습니다. 원인은 section `audit`의 `limit` 기본값(100)이 도구의 공통 입력 스키마에 남아 SDK가 모든 호출에 채우고 `limit`을 받지 않는 section이 그 값을 거절한 것입니다. `apps_review_plan`도 action `decide`의 `approvers` 기본값(`[]`) 때문에 기본 action(`list`)과 `review`, `drift`, `ingest`가 같은 방식으로 실패했습니다. 이제 여러 일을 하는 도구의 공통 입력 스키마에는 기본값이 없고 고른 일이 자기 기본값을 채웁니다(SPEC 12.4). 두 도구의 입력 스키마에서는 `limit`과 `approvers`의 `default`가 빠졌고 `limit`의 기본값은 `hackathon://guide/tools`에 적었습니다.
- 예제 `reference-2track`의 `roster` 칸에 시트 링크만 있고 탭과 열 이름이 없어서 MCP의 GitHub 도구(`status` 등)가 이 예제를 `event.yaml is invalid`로 거절했습니다. 이제 0.3.0 명단 시트의 탭과 열 이름, 가짜 시트 ID를 적어 두어 GitHub 도구가 이 예제를 읽습니다. `roster` 칸이 남아 있으므로 `check`는 지금처럼 경고(`ROSTER_DEPRECATED`)를 하나 냅니다.

출판 전 점검에서 아래도 고쳤습니다.

- add-on 도구 두 개를 켜서 도구가 18개가 되면 도구 설명과 인자 설명의 합계가 4,518자로 MCP-7의 4,096자를 넘었습니다. `hackathon://guide/tools`에 이미 있는 내용을 설명에서 덜어 내어 18개일 때 3,937자, 기본 16개일 때 3,492자가 되었습니다. 결정 패치 `evidence`의 `locator`·`quote` 설명은 스키마 안에서 일곱 번 되풀이되었으므로 입력 스키마와 `hackathon://schema/decision-patch`에서 빼고 `hackathon://guide/tools`와 prompt `import_decisions`에 한 번 적었습니다. 도구 이름, 인자, 출력은 그대로입니다.
- `github_ops`를 켜지 않은 대회에 GitHub 도구를 부르면 `roster` 칸이 없어도 `addons.github_ops`를 켜라는 오류가 먼저 나옵니다. 전에는 대회 시트를 만들라는 안내가 나왔지만 시트를 만들어도 그 대회에서는 GitHub 도구를 쓸 수 없었습니다.

## 0.3.0 (2026-12-01)

설정 영향: 수동 조치

MCP 클라이언트 허용 목록과 프롬프트에 적은 0.2.0 도구 이름을 새 이름으로 바꿉니다. 대회 설정 파일과 환경 변수는 그대로 씁니다(0.1.0 형식 `event.yaml`도 GitHub 도구가 그대로 읽고 점수·결과 도구를 쓸 때만 `event_get`이 보여 주는 변환본으로 v2로 옮깁니다).

**0.2.0에서 올릴 때 고칠 것.** 도구 이름이 크게 바뀌는 판입니다.

- **설정 파일**: 고칠 것이 없습니다. `events/<대회>/event.yaml`(0.1.0 형식), `HACKATHON_OPS_HOME`, 자격 환경 변수(`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_PATH`, `GITHUB_TOKEN`)를 그대로 씁니다. 점수·결과 도구(`event_get`, `event_plan`, `decisions_plan`)를 쓸 때만 `event_get`이 보여 주는 변환본으로 `event.yaml`을 v2로 옮깁니다.
- **MCP 등록**: 고정 버전을 `simple-hackathon-ops-mcp@0.3.0`으로 바꿉니다(`claude mcp add`의 `npx -y simple-hackathon-ops-mcp@0.3.0`, Claude Desktop 설정의 `args`). 서버 이름과 환경 변수는 그대로 둡니다.
- **도구 이름**: 도구 33개가 14개로 합쳐지고 옛 이름의 도구는 남지 않습니다. 아래 표대로 새 이름과 `action`·`section`을 씁니다. MCP 클라이언트의 도구 허용 목록(예: Claude Code `permissions.allow`의 `mcp__<서버 이름>__teams_list`)이나 저장해 둔 프롬프트·스크립트에 옛 이름이 있으면 고칩니다. `*_apply` 도구는 모두 `plan_apply` 하나가 되고 이 도구는 허용 목록에 넣어도 부를 때마다 사람의 확인을 받습니다. 모델은 서버 instructions의 옛 이름 → 새 이름 표를 읽고 새 도구를 고릅니다.

**바뀐 것.**

- 판정 엔진(core: 설정 검사, 점수, 순위, 상 배분)이 MCP 번들에 들어갑니다(SPEC 17 M2). 패키지는 그대로 런타임 의존성이 없는 파일 하나이고 core의 preset 파일 네 개가 `dist/presets/`에 함께 나갑니다.
- `event_get`을 더합니다. `events/<대회>/event.yaml`을 v2 설정(`schema: 2`)으로 읽어 검사 결과(규칙 ID, 경로, 문구)와 계산된 보기를 돌려줍니다. 보기에는 트랙·부문마다 리프 기준의 실효 비중과 만점, 최종 점수 식이나 가중합, 동점 규칙, 부문 규칙, 일정 타임라인, 켠 add-on이 있습니다. 읽기 전용이고 GitHub을 부르지 않습니다.
- `event_plan`을 더합니다. 설정 파일을 새 revision으로 반영하는 계획을 만들고 반영본과의 차이를 JSON Patch로 보여 줍니다. 검사 오류가 있으면 계획을 만들지 않습니다. `sample`에 팀, 심사위원별 원점수, 득표를 주면 새 설정으로 팀별 점수·순위·상을 계산하고 반영본 설정과 비교해 달라진 팀을 보여 줍니다. 표본의 팀·심사위원은 id로만 받고 이메일은 받지 않습니다.
- `plan_apply`를 더합니다. `event_plan`의 계획을 0.2.0과 같은 승인 흐름(elicitation, 확인 코드 5회 제한, 감사 기록, 15분 만료, 그사이 파일이나 반영본이 바뀌면 거절)으로 적용합니다. 대회 시트와 참가자 사이트가 생기기 전까지 반영본은 대회 폴더의 `applied/_config.json`과 `applied/event.json`이고 둘을 같은 revision으로 씁니다. 아래 도구 정리로 `plan_apply`는 모든 계획의 적용 도구가 됩니다.
- 0.1.0 형식의 `event.yaml`은 0.2.0 GitHub 도구가 그대로 읽습니다. `event_get`·`event_plan`은 그 파일을 읽지 않고 형식이 다르다는 진단(`V010_FORMAT`) 하나만 돌려줍니다.
- 감사 기록 조회(0.2.0의 `audit_query`, 이제 `status`의 section audit)가 대회 폴더의 감사 기록만 읽어 v2 설정 대회에서도 동작합니다.
- 점수 식이 SPEC 7.3의 규칙을 따릅니다(SPEC 7.6 #1–#4). `^`는 지수로 0부터 4까지의 정수만 받고 `a^2^2`나 괄호 없는 `-a^2`는 오류입니다. 이름은 영문 소문자로 세 마디(`screening.crit.idea`)까지 쓰고 함수 인자는 16개까지입니다. 기준 key도 영문 소문자로 시작해야 합니다(V3). 0으로 나누기와 음수의 제곱근은 지금처럼 0으로 계산하지만 이제 시뮬레이션의 팀 경고에 `DIV0: 최종 점수 식에서 …($.b.a[1])`처럼 코드와 식 안의 위치가 남습니다. 반올림은 부동소수 오차를 15자리로 정리한 뒤 하므로 `round(0.03 * 7.5, 2)`가 0.22가 아니라 0.23입니다. 식 오류에는 코드(`F_POW_CHAIN` 등)가 붙고 오타에는 가까운 이름을 제안합니다("jduge" → "judge").
- 조건과 부문이 SPEC 7.1을 따릅니다(SPEC 7.6 #5–#7). 정규식 조건 `matches`는 없앴고 설정에 남아 있으면 V24 오류입니다. 질문의 `pattern`·`regex`도 V24 오류이고 형식 검사는 text 질문의 `format`(`digits`, `alnum`, `email`, `url`, `github_login`)으로 합니다. 조건은 true·false 값과 Google 계정 도메인 `hosted_domain`을 읽고 `domain_in`은 하위 도메인까지 맞습니다(`kim@cs.example.ac.kr`은 `example.ac.kr`에 맞음). 조건은 중첩 16단계, 조건 100개, 목록 200개, 글자 값 200자까지 적을 수 있습니다. 부문의 `team_rule`에 `no_member`, `{ at_least: k }`, `{ at_most: k }`, `{ ratio: x }`, `{ pick: { by, order } }`를 더하고 트랙에 `division_as_of`(기본 `team_lock`)와 `unit`(기본 `team`)을 더합니다. 팀원이 없는 팀은 어떤 규칙도 만족하지 않습니다. 공개 `event.json`의 부문 규칙 키는 `teamRule`에서 `team_rule`로 바뀝니다.
- 검사 규칙 V16, V21, V23을 더합니다(SPEC 6.4). V16은 `pick`이 single·number·date가 아닌 질문을 읽으면 오류, 트랙의 마지막 부문이 모든 팀을 받지 않으면 경고, 부문을 팀 잠금 때 고정하는데 잠금 시각이 없으면 정보를 냅니다. V21은 주민등록번호를 받는 것으로 보이는 질문을 오류로, 여권번호 같은 다른 고유식별정보를 경고로 알립니다. V23은 공개 `event.json`에 이메일이나 비밀 모양 문자열이 있으면 오류를 냅니다(공개 문의처 `site.contact`는 예외). 조건에 메일 주소를 적은 것은 지금까지 V15 경고였고 이제 V23 오류입니다. 예제 `company-internal`은 마지막 부문(정직원)을 조건 없이 두고 부문을 첫 최종 제출 때 고정합니다.
- 트랙의 `division_mode` 기본값이 `declared`에서 `auto`로 바뀝니다(SPEC 19.4 Q15 ①). 팀이 부문을 고르지 않고 키트가 트랙의 부문 목록에서 위부터 처음 맞는 부문을 줍니다. 팀이 고르게 하려면 트랙에 `division_mode: declared`를 적습니다.
- `university-students` preset은 학적 질문만 두고 "휴학생은 신청할 수 없습니다" 규칙을 뺍니다(SPEC 19.4 Q15 ⑨). 재학생만 받으려면 profile의 `intake.eligibility`에 규칙을 적습니다. 예제 `reference-2track`은 profile에 이 규칙을 옮겨 지금처럼 휴학생을 막습니다. 아래 층이 위 층의 자격 규칙을 목록으로 통째로 바꾸면 사라지는 규칙의 수를 V13 정보(`ELIGIBILITY_REPLACED`)로 알립니다.
- 개인정보 고지 블록이 생깁니다(SPEC 6.2, V7). `privacy`에 `purpose`(목적), `items`(수집 항목), `retention: { days_after_event, winners_days }`(보유기간), `refusal`(거부 시 불이익), `contact`(문의처)를 적고 대회 설정(kind event)에 하나라도 빠지면 V7 오류입니다. 신청서 질문의 key와 로그인 이메일(`email`)이 모두 `items`에 있어야 합니다. 1차 형식의 `privacy.retention_days`는 없어졌습니다. 고지는 공개 `event.json`의 `privacy`에 실리고 `privacy.contact`는 `site.contact`처럼 메일 주소를 적을 수 있는 공개 문의처입니다(V23 예외). 두 예제의 profile에 고지 블록을 넣었습니다.
- 사이트 이미지(`site.logo`)를 검사합니다(V22). 그 값을 적은 설정 파일의 폴더 기준 상대 경로나 `data:image/` 값은 크기를 재서 1 MB를 넘으면 오류, 300 KB를 넘으면 경고를 내고 `https://` 이미지는 크기를 잴 수 없다고 경고합니다. 그 밖의 scheme, `/`로 시작하는 경로, `..`는 SCHEMA 오류입니다. 예제 `reference-2track`에 가짜 로고 `profiles/assets/logo.svg`를 더했습니다.
- MCP resource 세 개를 더합니다(SPEC 12.1, CFG-1). `hackathon://schema/event`는 설정 파일 한 장(profile·event 층)의 JSON Schema(2020-12)이고 편집기 자동완성에 쓸 수 있습니다. `hackathon://formula/reference`는 점수 식의 문법, 한도, 함수, 변수, 경고·오류 코드, 예시입니다. `hackathon://config/current/<대회 id>`는 그 대회의 반영본 설정(없으면 설정 파일을 해석한 값과 검사 수)입니다. 모두 읽기 전용이고 GitHub을 부르지 않습니다.
- 점수 v2가 들어갑니다(SPEC 7.2). `scoring.rubrics`·`scoring.stages`·`scoring.final`로 서면 예선과 본선처럼 단계를 나눌 수 있습니다. 루브릭의 `type: gate` 기준은 통과(1)·탈락(0) 표로 판정하고(`gate_rule` 기본 `majority`, 동수는 탈락) 단계의 `advance`(`top_n`, `top_percent`, `min_score`)로 다음 단계 진출 팀을 정하며 경계의 동점 팀은 모두 진출합니다. 단계마다 심사위원 편차를 `normalize: { method: zscore }`나 `minmax`로 맞출 수 있고 채점 수가 `min_entries`(기본 5)보다 적은 심사위원은 평균만 맞춥니다. `bonuses`는 팀원 조건(`when`, `team_rule`)에 맞는 팀에 점수를 더하고 최종 식은 `bonus`와 앞 단계 값(`paper.judge`, `paper.crit.idea`)을 읽습니다. 단계가 하나뿐인 대회는 지금처럼 `scoring.criteria` 축약형을 쓰고 이것은 `main` 단계 하나로 계산됩니다. 축약형 키와 단계형 키를 함께 적으면 SCHEMA 오류입니다. 단계형이면 공개 `event.json`에 단계별 루브릭(`stages`)이 실리고 `event_get` 보기에 `scoring_form`과 `stages`가 생깁니다.
- 결과 계산이 SPEC 7.4를 따릅니다(SPEC 19.4 Q15). 채점표가 없는 팀은 점수는 보여 주지만 순위가 없고(`rank: null`, `excluded: "UNSCORED"`) 상을 받지 않습니다. 최종 단계에 그런 팀이 있으면 다시 채점하거나 사유를 적은 제외 결정을 남길 때까지 공개를 막는 문제(`UNSCORED`)가 됩니다. 심사 module을 끈 대회는 이 규칙에서 빠집니다. 제출 module이 켜진 대회에서 최종 제출이 없는 팀은 결과 계산에서 빠지고 정보(`NOT_SUBMITTED`)만 남습니다. 상 경계에 끝까지 같은 팀이 자리보다 많으면 `scoring.unresolved_tie`(기본 `manual`)에 따라 그 상을 보류하고(`pending_tie`, 그 아래 상은 `pending_upstream`) 공개를 막습니다(`UNRESOLVED_TIE`). 지금처럼 공동 수상하려면 `unresolved_tie: share`를 적습니다. `tie_break` 기본값은 `[judge]`에서 빈 목록으로 바뀌므로 동점 규칙은 설정에 직접 적어야 합니다. 예제 `company-internal`의 정직원 부문은 이제 동점 규칙이 없습니다.
- `event_plan`의 `sample`이 단계(`scores[].stage`), 최종 제출 여부(`teams[].submitted`), 시험할 결정(`decisions`: 사유를 적은 `exclude`와 `tie_order`)을 받습니다. 시뮬레이션 결과에 공개 가능 여부(`publishable`), 공개를 막는 문제(`blocking`), 경고, 단계가 둘 이상일 때의 단계별 결과, 적용한 결정과 적용하지 못한 결정이 생기고 "1차 구현의 동작으로 계산했다"는 `engine_notes`는 없어집니다. 팀의 `rank`는 `null`일 수 있습니다.
- 검사 규칙 V17과 V20을 더합니다(SPEC 6.4). V17은 단계가 없는 루브릭을 가리키거나 단계 id가 겹치거나 최종 식이 마지막 단계의 값을 `<단계>.judge`로 읽거나 단계가 여럿인데 가산점에 `stage`가 없으면 오류, 게이트가 없는 단계의 `gate_rule`과 도달할 수 없는 `min_score`는 경고입니다. V20은 심사가 시작되어 잠긴 단계의 루브릭·가중치·식이 바뀌면 오류이고 잠금 정보를 넘기는 호출자(심사 시트가 생기는 M3)부터 동작합니다. V3은 루브릭마다 기준과 만점을, V15는 단계·최종 덮어쓰기의 `when`과 가산점 조건을 봅니다.
- 상을 독립된 항목(`prizes`)으로 적을 수 있습니다(SPEC 7.4). 상마다 `scope`(`overall`, `sponsor`, `special`, `{ track }`, `{ track, division }`), `place`, `count`, `method`(`rank`, `vote`, `manual`, `formula`), `ladder`, `opt_in`, `requires_addon`, `eligible`, `amount`를 적고 목록 순서대로 배분합니다. 같은 사다리의 상은 앞 상을 받은 팀을 건너뛰고 스폰서상·특별상·지원형 상은 기본으로 사다리가 없습니다. `prize_policy`로 팀당 최대 수상 수(`max_per_team`), 함께 받을 수 없는 상(`exclusive`), 빈 상 허용(`allow_vacant`, 기본 true)을 정합니다. 트랙별 상금표(`tracks.<id>.prizes`)는 순위 상의 축약형으로 그대로 쓰고 `prizes`보다 먼저 배분합니다. 결과의 상은 상 id, 쓴 순위(`pool`), 상태, 수상 팀(`awards`), 건너뛴 팀과 이유(`skipped`)를 보여 주고 운영진 지정상은 지정 결정이 있을 때까지, 인기상은 득표 자료가 있을 때까지 공개를 막습니다. 공개 `event.json`에 `prizes`가 있을 때만 실립니다.
- `results.public_level`(기본 `winners`, `ranks`, `scores`)로 공개 결과에 실을 범위를 정합니다(SPEC 7.4, Q14). `event_plan` 시뮬레이션은 이 값을 보여 주고 `ranks` 이상이면 "상을 받지 못한 팀의 등수도 공개되고 사이트 저장소에 남습니다"를 함께 알립니다.
- `event_plan`의 `sample`이 팀의 지원 상(`teams[].opt_ins`)과 상 결정(`manual_award`, `vacate`)을 받습니다. 동점 순서 결정(`tie_order`)은 순위 묶음이나 상의 pool(`*`, `<트랙>`, `<트랙>/<부문>`)을 `pool`로 적고 그 등수의 팀을 모두 적어야 합니다.
- 검사 규칙 V18과 V19를 더합니다(SPEC 6.4). V19는 상의 트랙·부문이 없거나 필요한 add-on이 꺼져 있거나 식 상에 `formula`가 없거나 운영진 지정상에 사다리를 적었거나 배타 묶음이 없는 상을 가리키거나 한 사다리에 성격이 다른 상이 섞이면 오류입니다. 사다리에서 등수가 거꾸로 가거나 트랙 상금표와 `prizes`를 함께 쓰거나 사다리 없이 성격이 같고 등수만 다른 상이 둘 이상이면(`PRIZE_LADDER_HINT`) 경고입니다. V18은 만점이 다른 루브릭의 팀을 함께 순위 매기는 상에 `max_total`을 쓰는 공통 척도식이 없으면 경고합니다. 식으로 주는 상의 식은 V4가 컴파일합니다.
- 0.1.0 설정을 v2로 옮기는 변환이 생깁니다(SPEC CFG-8, 계약서 11.6). core CLI `simple-hackathon migrate <event.yaml> --from 0.1.0 --out <폴더>`는 `<폴더>/events/<id>/event.yaml`을 쓰고(이미 있으면 덮어쓰지 않음) `event_get`은 0.1.0 파일에 같은 변환본(`migration`)과 채워야 할 항목(`MIGRATE_TODO`)을 함께 돌려줍니다. 트랙 템플릿 저장소와 쓰기 간격은 `addons.github_ops`(`templates`, `write_delay_ms`, 1000 미만이면 1000으로 올림)로, 준비 기간과 늦은 push 점검은 `addons.integrity_check`(`prep`, `late_push`)로, 팀 인원은 트랙의 `team_size`로 갑니다. 대회 이름은 0.1.0에 없어 대회 id를 임시로 넣습니다. 이 add-on 옵션은 공개 `event.json`에 실리지 않습니다.
- GitHub 도구가 v2 `event.yaml`도 읽습니다(MCP 설정 일원화). `addons.github_ops`가 켜져 있어야 하고 대회 시트가 생기는 M3(0.4.0)까지 `roster` 섹션을 v2 설정에 그대로 둡니다. 트랙 key는 v2 트랙 id이고 트랙 이름은 별칭으로도 맞춥니다. v2에서는 마감 전 공개 전환 막기를 끌 수 없어 GitHub 도구가 보는 마감은 늘 켜져 있습니다. 일정 변경(`event_plan`의 action schedule)은 v2 파일이면 `schedule.main.start`, `schedule.main.submit_deadline`, `tracks.<id>.submit_deadline`, `addons.integrity_check`에 씁니다.
- add-on 목록이 계약서 9.2를 따릅니다(SPEC 7.6 #11). `team_board`는 `team_finder`(팀원 모집 게시판)로 바뀝니다. `notices`(공지)와 심사위원 배정은 add-on이 아니라 기본 기능이고 `slide_preview`, `track_moves`, `mentor_queue`, `check_in`은 없어졌습니다. `upload`, `mail`, `integrity_check`, `apps_review`를 더합니다. `rsvp_waitlist`, `checkin`, `gallery`는 beta로 켤 수 있고 `ranked_judging`, `peer_vote`, `ai_score_input`, `certificates`, `guardian_consent`, `expo_tables`는 준비 중입니다. `integrity_check`와 `apps_review`는 `github_ops`가 켜져 있어야 합니다(V14). preset은 add-on을 켤 수 없습니다(V14, SPEC 7.6 #12). 예제 `company-internal`은 `notices` 대신 `award_show`를 켭니다.
- 도구를 SPEC 12.4대로 14개로 합칩니다(MCP-1, 0.2.0의 33개와 개발 중에 더한 `event_get`, `event_plan`, `plan_apply`, 아래의 `decisions_plan`, `setup_status`). 한 도구가 여러 일을 하면 `action`(계획·설정)이나 `section`(읽기)으로 고르고 빼면 기본 일을 합니다. 그 일의 인자가 아닌 값을 주면 어느 인자가 맞지 않는지 알려 주는 오류가 납니다. 적용은 모두 `plan_apply` 하나가 하므로 `*_apply` 도구가 없어지고 계획과 적용이 한 도구였던 `repos_freeze`, `team_move_member`, `event_close`, `schedule_set`은 계획만 만듭니다(`plan_id`·`confirm_code` 인자가 없어짐). 사람 승인 표시(`anthropic/requiresUserInteraction`)는 `plan_apply`에만 붙습니다. `reviewers_plan`의 `action`(sync, revoke_all)은 `repos_plan`(action reviewers)의 `mode`가 됩니다. `status`의 다음 할 일(`next`)은 도구 이름과 함께 `action`을 돌려줍니다. 옛 이름의 도구는 남기지 않으므로 0.2.0 이름으로 부르면 "도구 없음" 오류가 납니다(SPEC 19.4 Q17). 서버 instructions와 MCP README에도 같은 표가 있습니다.

  | 0.2.0 | 0.3.0 |
  | --- | --- |
  | `event_init` | `setup_wizard`(action init, 기본) |
  | `roster_source_set` | `setup_wizard`(action roster_source) |
  | `org_check` | `doctor` |
  | `roster_sources` | `doctor`(section roster) |
  | `status_report` | `status` |
  | `teams_list` | `status`(section teams) |
  | `reviewers_list` | `status`(section github) |
  | `audit_query` | `status`(section audit) |
  | `schedule_get` | `event_get`(section schedule) |
  | `schedule_set` | `event_plan`(action schedule) |
  | `github_handles_check` | `participants_plan` |
  | `roster_sync` | `teams_plan`(action roster_sync) |
  | `team_move_member` | `teams_plan`(action move_member) |
  | `org_settings_plan` | `repos_plan`(action org_settings) |
  | `repos_freeze` | `repos_plan`(action freeze) |
  | `repos_visibility_plan` | `repos_plan`(action visibility) |
  | `reviewers_plan` | `repos_plan`(action reviewers, `action` 인자는 `mode`로) |
  | `reviewer_set`, `reviewer_remove` | `repos_plan`(action reviewer_set, reviewer_remove) |
  | `repos_activity` | `repo_activity` |
  | `apps_list`, `app_review`, `app_decide`, `apps_drift`, `app_requests_ingest` | `apps_review_plan`(action list(기본), review, decide, drift, ingest) |
  | `event_close` | `privacy_plan` |
  | `org_settings_apply`, `teams_apply`, `repos_apply`, `repos_visibility_apply`, `reviewers_apply`, 두 단계 도구에 `plan_id`를 주던 두 번째 호출 | `plan_apply` |
- `decisions_plan`을 더합니다(SPEC 10.3, 17장 12번). 회의록·계획서·예산서에서 뽑은 결정 패치를 받아 규칙, 일정, 상금, 사이트 문구를 `event.yaml`에 고쳐 쓰고 새 반영본 revision을 만드는 계획을 돌려줍니다. 둘 다 `plan_apply`가 승인을 받은 뒤에 쓰고 `event.yaml`의 주석은 남습니다. 10.4의 허용 경로 밖(GitHub 설정, 개인정보 고지, 백엔드 등)은 이유와 함께 거부하고 고친 설정에 검사 오류가 있으면 계획을 만들지 않습니다. 팀과 스태프 결정은 대회 시트가 생기는 M3까지 검사만 하고 "M3에서 반영"으로 보여 주며 이메일은 가린 모양으로만 나옵니다. 스태프와 add-on 켜기는 높은 영향 항목으로 따로 나오고 승인 창에도 먼저 나옵니다. 원본이 대회 폴더나 작업 폴더 안의 텍스트 파일이면 결정마다 인용을 찾았는지 알려 주고 상금 합계(팀마다 `amount`)가 예산보다 크면 경고합니다. 계획과 감사 기록에는 원문 대신 파일 이름, 위치, 인용의 sha256만 남습니다. 패치 형식은 resource `hackathon://schema/decision-patch`, 문서를 읽는 절차는 prompt `import_decisions`입니다.
- `setup_status`를 더합니다(SPEC 17장 14번). 작업 폴더, 모드, GitHub 자격(App ID와 개인 키가 어디서 오는지, 개인 키가 읽히는지), 대회 폴더마다 설정 형식과 검사 오류 수, 명단용 Google 자격을 값 없이 보고하고 다음 단계를 알려 줍니다. 네트워크는 부르지 않습니다. GitHub 자격이 없을 때 GitHub 도구의 오류가 이 도구와 `setup_wizard`(action github)를 가리킵니다.
- `setup_wizard`에 action `github`와 `mode`를 더합니다(SPEC 17장 13번, 15번). `github`는 `127.0.0.1`의 일회용 페이지(15분, Host 검사, CSRF state)를 열어 GitHub App manifest로 org의 App을 만들거나 이미 있는 App의 ID와 개인 키 파일을 받습니다. App ID는 작업 폴더의 `config.json`에, 개인 키는 OS 키체인(macOS `security`, Linux `secret-tool`)이나 권한 0600 `secrets.env`에 두고 대화와 도구 결과에는 나오지 않습니다. 자격은 환경 변수, 키체인, `secrets.env` 순서로 찾으므로 지금처럼 환경 변수로 쓰던 설정은 그대로 동작합니다. `mode`는 비개발자 모드(guided, 기본)와 개발자 모드(developer)를 `config.json`에 쓰고 `HACKATHON_OPS_MODE`가 있으면 그것이 먼저입니다. 비개발자 모드에서 `event_plan`과 `decisions_plan`의 결과는 JSON Patch와 편집 값을 개수로만 보여 주고 개발자 모드는 전체와 설정 파일 위치를 보여 줍니다. 두 모드 모두 계획에 `layer: "event"`가 붙습니다.
- `setup_wizard`(action init)가 만드는 `event.yaml`이 v2 설정(`schema: 2`, `extends: preset:standard-2track@1`, `addons.github_ops`, 로컬 명단)이 됩니다. 0.2.0까지의 형식으로 만든 파일은 GitHub 도구가 그대로 읽습니다.
- 결과 계산이 입력과 채점표를 설계 문서 6.8의 경고로 알립니다(SPEC 17장 16번). 트랙이 없는 팀은 `TEAM_UNKNOWN_TRACK`으로 빠지고 트랙에 없는 부문은 `DIVISION_INVALID`로 부문 없음이 됩니다. 부문이 있는 트랙에서 부문이 없는 팀은 `DIVISION_MISSING` 경고와 공개를 막는 문제가 되고 부문별 순위에서 빠지며(`excluded: "DIVISION_MISSING"`) 트랙 전체(`<트랙>`)와 전체(`*`) 상의 후보로는 남습니다. 지금까지 `event_plan`의 시뮬레이션은 이런 팀을 `problems`에 적고 계산에서 뺐습니다. 단계가 없거나 팀이 없거나 그 단계의 참가 팀이 아니거나 루브릭에 없는 기준을 적은 채점표는 `ROW_UNKNOWN_STAGE`, `ROW_UNKNOWN_TEAM`, `ROW_NOT_ENTRANT`, `ROW_UNKNOWN_CRITERION` 경고를 냅니다(없는 단계는 지금까지 `problems`였음). 단계에 `judges_per_project`를 적으면 그보다 적게 집계된 팀에 `FEWER_JUDGES`, 정규화하는 단계에서 모든 심사위원이 모든 팀을 채점했으면 `NORMALIZE_FULL_PANEL` 경고가 나옵니다.
- `repo_activity`의 늦은 push 점검이 v2 설정의 `addons.integrity_check.late_push`(`enabled`, 트랙별 `tracks`)를 따릅니다. `integrity_check`가 꺼져 있으면 늦은 push를 표시하지 않고 결과의 `late_push_checks`가 트랙마다 점검 여부를 보여 줍니다. 마감은 공개 전환 차단에 그대로 쓰입니다. 0.1.0 형식 파일은 지금처럼 `freeze_enabled`를 따릅니다.
- add-on 목록에 키트에 들어온 버전(`since`, 설계 문서 D99)이 생깁니다. `github_ops`, `integrity_check`, `apps_review`는 0.3.0이고 나머지는 아직 없습니다. 이 키트 버전에 없는 add-on을 켜는 `event_plan`·`decisions_plan`은 "인기투표(popular_vote)은(는) 이 키트 버전에 아직 들어 있지 않습니다." 같은 경고를 냅니다. 시트와 사이트에 반영하는 0.4.0의 계획부터는 이런 설정을 거절합니다.
- MCP SDK를 v2(`@modelcontextprotocol/server` 2.4.0)로 올립니다(SPEC 12.2, MCP-10). 서버는 2025년 판과 2026-07-28판 클라이언트를 함께 받습니다. 2026판에서는 `plan_apply`의 승인 창을 `input_required`로 묻습니다. 돌아온 답은 서버가 보여 준 문구의 HMAC(requestState)과 같을 때만 적용합니다. 2025판 클라이언트에는 지금처럼 elicitation 요청으로 묻습니다.
- GitHub과 Google Sheets 호출을 Node 내장 `fetch` 클라이언트로 바꿉니다(SPEC 13.3 D2). GitHub App 인증, 설치 토큰 캐시, 한 번에 요청 하나, 쓰기 사이 1초, 한도 헤더를 따른 재시도는 0.2.0과 같고 Octokit과 google-auth-library가 번들에서 빠졌습니다. 번들은 0.2.0의 1,423,240 B에서 855,067 B(gzip 268,155 B)로 줄었습니다.
- 대회 설정에서 바꿀 수 없는 잠긴 키(V12)가 SPEC 15.1대로 다섯 개가 됩니다. `teams.one_per_person`(늘 `true`)과 `scoring.locks.rubric_on_stage_open`(늘 `true`)이 더해졌습니다. preset이 add-on을 켜면 V14 오류인 규칙이 운영진이 직접 쓴 `kind: preset` 파일에도 적용됩니다.
- 설정으로 끌 수 없는 규칙(SPEC 15.1)마다 위반을 시도하는 시험(`packages/*/test/locked-invariants.test.ts`)과 런타임 코드·설정 템플릿·예제의 조직 흔적(example 도메인이 아닌 이메일, Google ID)을 찾는 brand scan(`scripts/brand-scan.mjs`, CI와 `release:check`)을 더합니다. 출판 전에는 brand scan이 시험 폴더도 봅니다. 빌드한 번들을 MCP SDK 클라이언트로 띄우는 end-to-end 시험(`npm run smoke:e2e`: 도구 표면, `setup_status`, `setup_wizard` 페이지, 승인 세 경로, `import_decisions`, 두 모드, `npm pack` 설치본)은 CI와 `release:check`에서 돕니다.
- 설정 오류 목록이 YAML 오류의 파일을 작업 폴더 기준 경로로 보여 줍니다. 전에는 운영진 PC의 절대 경로가 도구 결과에 나왔습니다.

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
- 0.1.0 사용자 안내: 도구 이름은 그대로입니다. `*_apply` 툴의 `confirm_code`는 필수에서 선택으로 바뀌었고(elicitation을 지원하는 클라이언트에서는 주지 않음) `repos_freeze`·`team_move_member`·`event_close`는 `plan_id`만으로도 적용 단계를 부를 수 있습니다. 적용할 수 있는 툴에는 `_meta`의 `anthropic/requiresUserInteraction` 표시가 붙습니다.
- `schedule_set`이 마감을 끄거나 지우거나 앞당기면 바로 쓰지 않고 계획(`plan_id`)을 돌려줍니다. 사람이 승인한 뒤 `plan_id`(elicitation이 없으면 `confirm_code`도)로 다시 불러야 `event.yaml`에 저장됩니다. 새 선택 인자 `plan_id`, `confirm_code`가 생겼고 마감을 미루거나 새로 정하는 변경, 준비 기간과 시작 시각은 0.1.0처럼 바로 씁니다.
- `repos_visibility_plan`이 마감을 알 수 없는 트랙을 마감 전으로 봅니다(SPEC GH-6). 0.1.0은 마감 판정이 꺼져 있거나 `freeze_at`이 없는 트랙의 repo를 언제든 public으로 바꾸고 다른 트랙이 아직 진행 중인지도 보지 않았습니다. 이제 그런 repo는 private으로 남기고 그런 트랙이 하나라도 있으면 다른 트랙의 public 전환도 거절합니다. 마감 판정을 끈 트랙이 있는 대회는 공개할 때 `allow_while_running: true`를 주거나 `schedule_set`으로 마감을 다시 정해야 합니다. `event.yaml`을 고칠 필요는 없습니다.
- `repos_freeze`가 설치된 GitHub App 목록을 읽지 못하면(권한 부족, 네트워크 오류, rate limit) 계획 경고에 "Could not check installed apps"와 그 이유를 남깁니다. 0.1.0은 이 실패를 조용히 넘겨 잠근 뒤에도 쓸 수 있는 앱이 없는 것처럼 보였습니다. `archive: true`면 모든 앱이 막히므로 확인하지 않습니다.
- `app_requests_ingest`가 날짜(`date`)를 읽을 수 없는 메일을 `rejected`에 이유와 함께 넣고 건너뜁니다. 0.1.0은 그런 메일이 하나라도 있으면 호출 전체가 오류로 끝났습니다.
- 바깥에서 들어온 글이 도구 결과에 실릴 때 제어 문자와 양방향 문자를 지우고 길이를 줄입니다(SPEC 12.3, MCP-8). 0.1.0은 브랜치 이름, 파일 경로, 팀 이름에만 이렇게 했습니다. 이제 공개 신청 폼에서 온 참가자 이름(40자)과 팀 번호·트랙 값, 가린 이메일, 거절한 메일 제목, 앱 설치 요청의 앱 이름, GitHub App 이름, 시트의 제목·탭·열 이름도 같은 처리를 거칩니다. 이름이 40자를 넘으면 결과에서 잘려 보입니다.
- 서버가 알리는 버전을 `package.json`에서 읽습니다. 0.1.0까지는 코드에 적힌 숫자였습니다.
- 저장소 이름이 `SimpleHackathon`으로 바뀌어 패키지의 저장소·이슈 링크가 새 주소를 가리킵니다.

## 0.1.0 (2026-11-09)

설정 영향: 없음(첫 판)

- 처음 공개한 판입니다. 대회용 GitHub org를 운영하는 MCP 서버이고 도구는 32개입니다.
