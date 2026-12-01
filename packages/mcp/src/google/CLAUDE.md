# packages/mcp/src/google

MCP의 Google 쪽입니다(SPEC 8장, 9.4, 14.4 PROV, M3 H·I). 예산 영역은 "Google·백엔드"이고 `plans/backend.ts`만 "계획·반영본"에 셉니다(`test/budget.test.ts`).

## 파일

- `clasp.ts`: clasp를 `npx -y @google/clasp@3.4.1`로 부르고 실패를 오류 문구로 나눕니다. Windows에서는 `npx.cmd`를 셸로 부르므로 인자는 `[\w@./:=-]`만 넘깁니다. 이메일과 토큰처럼 보이는 글은 결과에 싣기 전에 가립니다.
- `preflight.ts`: `google_preflight`입니다. clasp를 내려받지 않고(`npx --no`) 사람이 할 단계를 돌려줍니다. Tier 0 템플릿 주소 `TIER0_TEMPLATE_URL`은 키트 계정이 생길 때까지 `null`이고 그동안 Tier 0은 붙여 넣기 경로로 안내합니다.
- `backend-client.ts`: 백엔드 요청(health, 연결 코드 교환, HMAC 운영자 요청)입니다. 리디렉션은 손으로 따라가며 `script.googleusercontent.com`이나 같은 출처만 받습니다.
- `binding.ts`: `events/<id>/binding.json`과 운영자 키(키체인 이름 `BACKEND_OPERATOR_KEY.<대회>.<운영자 id>`)입니다.
- `wizard.ts`: `setup_wizard` action `google`의 페이지입니다. 페이지 서버(토큰, TTL, Host, CSRF)는 `setup/page.ts`가 맡습니다.
- `deploy.ts`: tarball의 `dist/backend/`를 `dist/SHA256SUMS`와 맞춰 읽고 clasp 단계(프로젝트, push, 버전, 배포)를 합니다.
- `doctor.ts`: `doctor` section `backend`입니다.
- `tools.ts`: `backend_plan`, `backend_check`(`doctor` section `backend`), `participants_status`(`participants_plan` action `status`)를 등록합니다.
- `roster.ts`: 대회 시트의 명단입니다(M3 K). 묶인 대회의 명단을 `roster_get`으로 읽어 `buildRoster`가 받는 표로 바꾸고(`config/load.ts`의 `SHEET_ROSTER`), 선발 상태 계획과 `decisions_plan`의 팀·스태프 쓰기를 합니다. 계획에는 이메일 대신 `hide()`가 준 sha256만 두고 적용 때 시트와 이 프로세스가 받은 값에서 되찾으므로 상태 DB에는 이메일이 남지 않습니다.

## 규칙

- 비밀(운영자 키)은 도구 인자, 결과, 오류에 싣지 않습니다. 키는 마법사 페이지에서 바로 키체인이나 `secrets.env`로 갑니다(SET-2).
- Google 주소(`script.google.com`, `oauth2.googleapis.com`)와 clasp 실행 파일을 바꾸는 설정이나 환경 변수를 만들지 않습니다. 시험은 `test/e2e/preload.mjs`와 `test/google-fakes.ts`로만 가짜에 보냅니다.
- 웹 앱 주소는 clasp 출력이나 운영자가 준 값만 쓰고 배포 ID로 조립하지 않습니다(SPEC 8.4의 4번).
- `backend_plan`의 계산은 `binding.json`만 보고 하므로 단계가 끝날 때마다 바인딩에 적습니다. 그래야 멈춘 적용을 같은 계획으로 이어 할 수 있습니다.

## M3 B 단계가 실제 Google로 확인할 가정

코드에는 `B:`로 표시했습니다.

- clasp 3.4.1의 명령 이름과 인자(`create-script --type sheets --title --rootDir`, `push --force`, `create-version <설명>`, `list-versions`, `create-deployment --versionNumber --description`, `update-deployment <id> --versionNumber`), 출력(`Created version N`, `Deployed <id> @N`, `.clasp.json`의 `parentId`)과 오류 문구(`clasp.ts`의 `PATTERNS`).
- 배포 출력에 웹 앱 주소가 나오는지. 나오지 않으면 운영자가 편집기의 주소를 마법사에 넣습니다.
- `npx --no`가 내려받지 않은 clasp를 실행하지 않고 "missing packages" 문구로 실패하는지, 이미 받은 clasp는 npx 캐시에서 그대로 쓰는지.
- 로그인한 계정의 Apps Script API가 꺼졌을 때 `show-authorized-user`도 실패하는지. 실패하지 않으면 `google_preflight`는 첫 `create`까지 API 상태를 "모름"으로 둡니다.
- 승인 전 페이지(HTTP 200, "Authorization needed")와 로그인 이동(`accounts.google.com`)의 모양, POST가 302로 `script.googleusercontent.com/macros/echo`에 가는지.
