# packages/site

참가자 사이트입니다(SPEC 11장, SITE-1\~16). 빌드 도구 없이 브라우저가 그대로 읽는 정적 파일이고 출판하지 않는 작업 공간입니다. MCP 빌드가 이 폴더의 산출물을 tarball의 `dist/site/`에 담고 게시할 때 사이트 저장소의 `kit/<버전>/`에 커밋합니다(SPEC 18.1, SITE-4).

## 구조

- `i18n/ko.json`, `i18n/en.json`: 문자열 표입니다. 화면의 모든 문구는 여기서 읽고 두 언어의 키와 자리표시(`{date}`)가 같아야 합니다(`test/strings.test.mjs`). 참가자에게 보이는 판정 문장(부문 근거, 신청서 오류)은 core의 `packages/core/src/i18n/rules.*.json` 틀을 씁니다.
- `assets/tokens.css`: 테마 토큰입니다. 색, 글꼴, 간격은 여기의 CSS 변수로만 정합니다. 기본 테마는 ENDPoinT 2026 디자인을 바탕으로 하되 로고·이름·학교 표식은 넣지 않습니다(SPEC 11.5, SITE-11). 대회의 `site.accent`는 셸이 `--accent`로 씁니다.

## 런타임 계약

셸 생성기(`src/shell.mjs`, MCP가 가져다 쓰는 타입은 `src/shell.d.mts`), 화면 진입점(`src/app.js`), 공개 화면, 신청 화면과 브라우저용 데모 백엔드가 있습니다. `scripts/build.mjs`가 데모를 만들고 MCP 빌드가 같은 코드로 배포 자산을 복사합니다.

- 모든 화면을 `event.json`과 문자열 표에서 그립니다. 런타임 코드에 ISO 날짜, Google 외 주소, 문자열 표 밖의 한국어를 넣지 않습니다(`scripts/runtime-lint.mjs`, LEAN-7).
- 판정은 core의 rules 번들(`packages/core/dist/rules.min.js`, 전역 `SHK`)로 합니다. 신청서 검사는 `SHK.validateApplication(eventJson.intake, input)`, 모집 기간과 마감은 `SHK.trackWindows(eventJson, track)`와 `SHK.isoToMs`입니다. 같은 함수를 백엔드가 권위 있게 다시 돌리므로 사이트는 미리보기만 합니다.
- 백엔드와는 `text/plain` POST 하나로 이야기합니다. 요청과 응답 모양은 `packages/backend/CLAUDE.md`의 "참가자 요청" 절에 있습니다. 로그인 뒤 `me`는 한 번만 부르고 폴링하지 않습니다(SITE-6, BE-12).
- 크기 예산은 SPEC 11.6입니다(core JS 1,200줄·45 KB, CSS 600줄·25 KB, 셸 150줄, 첫 화면 100 KB·gzip 35 KB에 `rules.min.js` 포함). `test/site.test.mjs`가 셉니다.
- 시험은 `node --test`(`test/*.test.mjs`)입니다. 백엔드와 함께 도는 시험은 `packages/backend/test/fake-webapp.mjs`(가짜 웹 앱)와 `fake-google.mjs`(시험용 ID 토큰)를 씁니다.
