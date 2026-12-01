# packages/backend

범용 백엔드입니다(SPEC 5.1, 14.5 BE). 대회별 코드가 없는 Google Apps Script 하나이고 대회의 차이는 시트 `_config` 탭의 데이터뿐입니다(BE-1). 출판하지 않는 작업 공간이고 MCP 빌드가 산출물을 tarball의 `dist/backend/`에 담습니다(SPEC 18.1).

## 시험

Google 계정 없이 돕니다(M3 계획서 4절). `node --test`로 `test/*.test.mjs`를 돌립니다.

- `test/harness/`: `.gs` 파일을 Node `vm`에서 돌리는 가짜 Apps Script입니다. 요청마다 새 실행(전역이 남지 않음)이고 내장 함수는 ES2019까지만 있습니다. 시트, 속성, 캐시는 요청 사이에 남습니다. 가짜 서비스가 실제와 다를 수 있는 곳은 파일 주석에 적었고 M3 B 단계의 실제 응답으로 맞춥니다.
- `test/fake-google.mjs`: 가짜 tokeninfo와 시험용 ID 토큰입니다. 토큰은 가짜 서명이라 실제 Google이 받지 않습니다. 실제 토큰으로 바꾸지 않습니다.
- `test/fake-webapp.mjs`: 하니스를 웹 앱 주소처럼 HTTP로 감쌉니다. 실제처럼 302로 결과 주소에 보내고 승인 전 페이지와 로그인 이동을 흉내 냅니다(PROV-4).

가짜는 시험에서만 씁니다. 백엔드와 MCP의 출판물에는 Google 주소를 바꾸는 설정이 없습니다.
