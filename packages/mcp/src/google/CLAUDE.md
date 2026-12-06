# packages/mcp/src/google

MCP의 Google 쪽입니다(SPEC 8장, 9.4, 14.4 PROV, M3 H·I). 예산 영역은 "Google·백엔드"이고 `plans/backend.ts`만 "계획·반영본"에 셉니다(`test/budget.test.ts`).

## 파일

- `clasp.ts`: clasp를 `npx -y @google/clasp@3.4.1`로 부르고 실패를 오류 문구로 나눕니다. Windows에서는 `npx.cmd`를 셸로 부르므로 인자는 `[\w@./:=-]`만 넘깁니다. 이메일과 토큰처럼 보이는 글은 결과에 싣기 전에 가립니다.
- `preflight.ts`: `google_preflight`입니다. clasp를 내려받지 않고(`npx --no`) 사람이 할 단계를 돌려줍니다. Tier 0 템플릿 주소 `TIER0_TEMPLATE_URL`은 키트 시험 계정에 있는 공개 템플릿의 `/copy` 링크이고 Tier 0 단계(`TEMPLATE_PATH`, `backend_plan`의 `tier0Guide`)가 이 링크를 안내합니다. 2026-12-06 소유자가 링크 공개와 이 주소를 승인했고 시트 ID가 든 그 한 줄만 `brand-scan: allow`로 뺍니다. 이 값을 `null`로 두면 붙여 넣기 경로(`PASTE_PATH`)로 안내합니다. 템플릿 코드는 릴리스마다 `npm run rehearsal:google -- --template`이 갱신합니다(CONTRIBUTING, SPEC 18.4).
- `backend-client.ts`: 백엔드 요청(health, 연결 코드 교환, HMAC 운영자 요청)입니다. 리디렉션은 손으로 따라가며 `script.googleusercontent.com`이나 같은 출처만 받습니다.
- `binding.ts`: `events/<id>/binding.json`과 운영자 키(키체인 이름 `BACKEND_OPERATOR_KEY.<대회>.<운영자 id>`)입니다.
- `wizard.ts`: `setup_wizard` action `google`의 페이지입니다. 페이지 서버(토큰, TTL, Host, CSRF)는 `setup/page.ts`가 맡습니다. 참가자 로그인 클라이언트 ID는 `config.json`과 그 대회 `event.yaml`의 `site.google_client_id`에 쓰고 시트 `_config`에는 `event_plan`이 반영합니다(SPEC 9.4).
- `deploy.ts`: tarball의 `dist/backend/`를 `dist/SHA256SUMS`와 맞춰 읽고 clasp 단계(프로젝트, push, 버전, 배포)를 합니다.
- `doctor.ts`: `doctor` section `backend`입니다.
- `tools.ts`: `backend_plan`, `backend_check`(`doctor` section `backend`), `participants_status`(`participants_plan` action `status`)를 등록합니다.
- `roster.ts`: 대회 시트의 명단입니다(M3 K). 묶인 대회의 명단을 `roster_get`으로 읽어 `buildRoster`가 받는 표로 바꾸고(`config/load.ts`의 `SHEET_ROSTER`) 선발 상태 계획과 `decisions_plan`의 팀·스태프 쓰기를 합니다. 계획에는 이메일 대신 `hide()`가 준 sha256만 두고 적용 때 시트와 이 프로세스가 받은 값에서 되찾으므로 상태 DB에는 이메일이 남지 않습니다.

## 규칙

- 비밀(운영자 키)은 도구 인자, 결과, 오류에 싣지 않습니다. 키는 마법사 페이지에서 바로 키체인이나 `secrets.env`로 갑니다(SET-2).
- Google 주소(`script.google.com`, `oauth2.googleapis.com`)와 clasp 실행 파일을 바꾸는 설정이나 환경 변수를 만들지 않습니다. 시험은 `test/e2e/preload.mjs`와 `test/google-fakes.ts`로만 가짜에 보냅니다.
- 웹 앱 주소는 clasp 출력이나 운영자가 준 값만 쓰고 배포 ID로 조립하지 않습니다(SPEC 8.4의 4번).
- `backend_plan`의 계산은 `binding.json`만 보고 하므로 단계가 끝날 때마다 바인딩에 적습니다. 그래야 멈춘 적용을 같은 계획으로 이어 할 수 있습니다.

## 실제 Google로 확인한 것과 남은 가정

2026-12-06 M3 B 단계에서 키트 시험 계정과 실제 clasp 3.4.1로 확인했습니다(SPEC 8.7, `packages/backend/test/fixtures/google-real.json`). 가짜 clasp와 가짜 웹 앱은 이 출력을 따르고 `test/fake-clasp.test.ts`와 백엔드 `test/harness.test.mjs`가 기준 자료와 맞춰 봅니다.

- 명령과 인자는 키트가 쓰는 그대로 됩니다. 출력은 `Created version N`, `Deployed <id> @N`, 갱신 때 `Redeployed <id> @N`이고 `.clasp.json`의 `parentId`는 글 하나입니다. `create-script`는 기본 `appsscript.json`을 rootDir에 받아 두므로 키트는 그 뒤에 파일을 씁니다.
- 배포 명령은 웹 앱 주소를 내지 않습니다. `deploy.ts`는 이어서 `open-web-app <id>`를 부르고 터미널이 아닌 출력에 찍힌 주소를 씁니다.
- `npx --no`는 받지 않은 clasp를 "npx canceled due to missing packages"로 거절합니다. 로그인하지 않은 `show-authorized-user`는 "Not logged in."(종료 코드 0)이고 다른 명령은 "No credentials found."(종료 코드 1)입니다.
- 승인 전 웹 앱은 리디렉션 없이 HTTP 403 HTML("액세스 거부됨")이고 액세스가 "모든 사용자"가 아니면 `accounts.google.com/ServiceLogin`으로 302입니다. 승인 뒤 GET·POST는 302로 `script.googleusercontent.com/macros/echo`에 갑니다.
- 배포를 갱신하면 약 2분 동안 옛 버전과 새 버전이 번갈아 답합니다(SPEC 8.5). `backend-client.ts`의 `healthAfter`가 바인딩의 `deployed_at`에서 150초 동안 다시 묻고 `backend_plan`의 health 단계와 `doctor`가 그것을 씁니다. 실제 health의 sha256은 `Build.gs`에 적힌 값이라 시험의 코드 묶음도 `Build.gs`를 맞춰 만듭니다.

시험 계정으로 만들 수 없어 아직 보지 못한 것은 API가 꺼졌을 때, Workspace 정책 차단, 버전 200개의 오류 문구입니다(`clasp.ts`의 `PATTERNS`).
