# packages/backend

범용 백엔드입니다(SPEC 5.1, 14.5 BE). 대회별 코드가 없는 Google Apps Script 하나이고 대회의 차이는 시트 `_config` 탭의 데이터뿐입니다(BE-1). 출판하지 않는 작업 공간이고 MCP 빌드가 산출물을 tarball의 `dist/backend/`에 담습니다(SPEC 18.1).

## 시험

Google 계정 없이 돕니다(M3 계획서 4절). `node --test`로 `test/*.test.mjs`를 돌립니다.

- `test/harness/`: `.gs` 파일을 Node `vm`에서 돌리는 가짜 Apps Script입니다. 요청마다 새 실행(전역이 남지 않음)이고 내장 함수는 ES2019까지만 있습니다. 시트, 속성, 캐시는 요청 사이에 남습니다. 가짜 서비스가 실제와 다를 수 있는 곳은 파일 주석에 적었고 M3 B 단계의 실제 응답으로 맞춥니다.
- `test/fake-google.mjs`: 가짜 tokeninfo와 시험용 ID 토큰입니다. 토큰은 가짜 서명이라 실제 Google이 받지 않습니다. 실제 토큰으로 바꾸지 않습니다.
- `test/fake-webapp.mjs`: 하니스를 웹 앱 주소처럼 HTTP로 감쌉니다. 실제처럼 302로 결과 주소에 보내고 승인 전 페이지와 로그인 이동을 흉내 냅니다(PROV-4). `deployment: null`이면 아무 배포 ID에나 답하고 `echo`를 주면 302가 그 출처(예: `https://script.googleusercontent.com`)를 가리킵니다. MCP 시험이 이 둘로 가짜 clasp가 배포한 코드를 돌립니다.
- 하니스의 `deploy(files)`는 다음 실행부터 다른 코드를 돌립니다. 배포를 다른 버전으로 옮긴 것과 같아서 시트, 속성, 캐시는 그대로입니다.

가짜는 시험에서만 씁니다. 백엔드와 MCP의 출판물에는 Google 주소를 바꾸는 설정이 없습니다.

## 코드와 빌드

- `src/Core.gs`: 대회별 코드가 없는 백엔드입니다(BE-1). LEAN-4에 따라 1,000코드줄 이하이고 `test/operator.test.mjs`가 셉니다. Apps Script V8에서 돌지만 내장 함수는 ES2019까지만 씁니다.
- `src/manifest.mjs`: `appsscript.json` 생성기입니다(PROV-3, ADD-5). 웹 앱은 `USER_DEPLOYING` + `ANYONE_ANONYMOUS`이고 권한은 기본 셋에 켠 add-on의 권한만 더합니다. MCP의 `backend_plan`이 `manifest.d.mts`의 타입으로 가져다 씁니다.
- `scripts/build.mjs`: `dist/`에 `Core.gs`(소스와 `i18n/ko.json`의 안내 문구), `Rules.gs`(core rules 번들, 전역 `SHK`), `Build.gs`(키트 버전, 두 파일의 sha256, 권한), `appsscript.json`, `SHA256SUMS`를 씁니다. MCP의 `scripts/bundle.mjs`가 같은 함수로 tarball의 `dist/backend/`와 `dist/SHA256SUMS`를 만듭니다(소유자 결정 6). 시험은 빌드 결과를 메모리에서 만들어 씁니다.

## 요청 형식

모든 응답은 JSON입니다. 실패는 `{ ok: false, error, message }`이고 `error`는 바뀌지 않는 코드, `message`는 한국어 안내입니다.

- `GET`(익명): health입니다(BE-7, BE-8). `{ ok, kit, backend, modules, schema, script_id, config_revision, missing_scopes, secrets: { operator_keys }, setup, sha256: { "Core.gs", "Rules.gs" }, self_test, config_error }`이고 값이나 이메일은 담지 않습니다.
- `POST { action: "connect", code }`: 시트 메뉴 "연결"·"운영자 추가"가 보여 준 10분짜리 일회용 코드(12자, 대시와 대소문자 무시)를 운영자 키로 바꿉니다. 응답 `{ ok, operator, key, script_id, sheet_id, kit }`의 key는 이때 한 번만 나옵니다. 틀린 코드가 10분에 20번이면 그 10분 동안 `too_many`입니다.
- `POST { action: "op", operator, ts, nonce, body, sig }`: 운영자 요청입니다(BE-5). `body`는 `{ type, ... }`를 JSON 문자열로 넣고 `sig`는 `HMAC-SHA256(key, operator + "\n" + ts + "\n" + nonce + "\n" + body)`의 base64url(패딩 없음)입니다. `ts`는 밀리초이고 백엔드 시각과 5분 넘게 다르면 `clock`, nonce(16\~64자 `[A-Za-z0-9_-]`)를 다시 쓰면 `replay`입니다. type은 `config_get`, `config_put { tab, expect? }`, `log_get { limit }`와 명단 요청 넷(`roster_get`, `status_put`, `teams_put`, `staff_put`)입니다. `config_put`은 revision이 올라갈 때만 쓰고 `expect`를 주면 시트의 지금 revision이 그 값일 때만 씁니다. 이때는 한 revision 아래로 되돌려 쓸 수도 있어서 MCP가 사이트 커밋에 실패한 revision을 되돌릴 때 씁니다(CFG-6). Node 쪽 서명 예시는 `test/helpers.mjs`의 `signed()`입니다.
- 명단 요청(BE-3, APP-5): `roster_get`은 `participants`(이메일, 선발 상태, 트랙, 답), `teams`, `staff`와 두 탭의 hash(`teams_hash`, `staff_hash`)를 돌려주고 계정 ID(`sub`)와 nonce는 싣지 않습니다. `status_put { changes: [{ email, from, to }] }`는 선발 상태를 `applied`, `accepted`, `waitlisted`, `rejected` 가운데 하나로 바꾸고 한 줄이라도 지금 상태가 `from`이 아니면 아무것도 쓰지 않습니다(`stale_roster`). 참가자가 신청을 고쳐도(`update`) 선발 상태는 그대로입니다. `teams_put { teams: [{ team, track, name, members: [{ email, role }] }], expect }`와 `staff_put { staff: [{ email, role, tracks }], expect }`는 탭을 통째로 바꾸고 `expect`가 지금 탭의 hash와 같을 때만 씁니다. 한 사람은 한 팀에만 들고 staff의 역할은 `judge`, `mentor`, `staff`뿐이라 이 경로로 운영자를 더할 수 없습니다(SPEC 10.5).
- 참가자 요청 `POST { action, id_token, nonce, payload }`(BE-4, APP-7)는 사이트가 `text/plain`으로 보냅니다. `id_token`은 Google Identity Services가 준 ID 토큰이고 백엔드가 tokeninfo로 aud(`site.google_client_id`), iss, exp, email_verified를 확인합니다. 이메일은 토큰에서만 꺼냅니다. `nonce`는 16\~64자 `[A-Za-z0-9_-]`이고 `me` 말고는 꼭 있어야 하며 같은 nonce의 두 번째 요청은 첫 응답을 그대로 돌려줍니다.
  - `me`: `{ ok, email, recruit: "before" | "open" | "closed", application: null | { status, track, answers, consents, applied_at, updated_at } }`. 로그인 뒤 한 번만 부릅니다(SITE-6).
  - `apply` / `update`: `payload = { track?, answers: { 질문 key: 값 }, accepted: { 동의 key: 버전 } }`. 트랙이 하나면 `track`을 빼도 됩니다. 키트 동의 `age_14_plus`(버전 `"1"`)는 늘 들어갑니다. 검사에 걸리면 `{ ok: false, error: "invalid", fields: [{ key, code, params }], eligibility }`이고 code는 core `FieldErrorCode`입니다. 화면 문구는 사이트 문자열 표에서 고릅니다.
  - `cancel`: `payload = {}`. 모집 기간 안에만 됩니다.
  - 오류 코드: `auth_failed`, `busy`(1분 거절 상한), `not_ready`(설정이나 로그인 클라이언트 없음), `bad_request`, `not_open`, `closed`, `already_applied`, `not_found`, `invalid`.

## 시트

`setup()`(메뉴 "연결"이 부름)이 탭 `Setup`, `participants`, `teams`, `staff`, `_config`, `_results`, `_log`를 만들고 머리글을 씁니다. `_config`·`_results`·`_log`·`Setup`은 소유자만 고칠 수 있게, 데이터 탭은 경고만 하게 보호합니다(BE-13). 두 번 불러도 같습니다.

`_config`는 `["revision", n]`, `["config_hash", h]`, `["public_hash", h]`, `["chunks", k]`, 그리고 `["chunk", 글 40,000자 이하, n]` k줄입니다. 조각을 먼저 쓰고 revision 줄을 마지막에 바꿉니다. 읽을 때 조각의 revision이 다르면 쓰는 중으로 보고 거절합니다. 읽은 설정은 revision을 키로 캐시에 6시간 두고 `config_put`이 바로 비웁니다(BE-2). 모양은 `SHK.readConfigShape`가 봅니다.

## 실제 Apps Script로 확인한 것과 남은 가정

2026-12-06 M3 B 단계에서 키트 시험 계정으로 확인했습니다(SPEC 8.7). 실제 응답의 모양은 `test/fixtures/google-real.json`에 있습니다.

- 셀 서식 `"@"`만으로는 `setValues`로 쓴 `=`로 시작하는 글이 수식이 됩니다. 작은따옴표를 앞에 붙이면 글자로 남고 읽을 때 빠집니다. 그래서 사용자 글은 모두 `putText_`로 씁니다(BE-11). 하니스도 그렇게 흉내 냅니다.
- `Utilities.computeHmacSha256Signature`와 `computeDigest`는 문자셋을 주지 않으면 글을 ISO-8859-1로 읽고 나머지 글자를 `?`로 바꿉니다. 늘 `Utilities.Charset.UTF_8`을 넘깁니다.
- 익명 웹 앱 실행에서도 `getAuthorizationInfo(FULL).getAuthorizedScopes()`가 배포자가 승인한 권한을 돌려주고 웹 앱의 `ScriptApp.getService().getUrl()`은 `/exec` 주소입니다.
- `CacheService`는 값 102,400자, 키 250자까지 받습니다. `LockService.tryLock`은 같은 실행 안에서 다시 불러도 `true`입니다.
- tokeninfo는 위조 토큰에 400 `invalid_token`을 줍니다.

아직 실제로 보지 못한 가정은 코드에 `B:`로 남겼습니다.

- 메뉴에서 부른 `ScriptApp.getService().getUrl()`이 배포 주소를 돌려주는지.
- Workspace 계정의 토큰에 tokeninfo가 `hd`를 주는지(유효한 토큰의 `email_verified`가 글 `"true"`인 것은 확인함).
- 다른 편집자가 있는 시트에서 `removeEditors(getEditors())` 뒤 소유자만 남는지(시험 계정이 하나라 보지 못함).
