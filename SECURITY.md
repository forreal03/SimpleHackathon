# 보안 정책

## 지원 버전

| 구성 요소 | 보안 수정을 받는 버전 |
| --- | --- |
| MCP 서버 [`simple-hackathon-ops-mcp`](https://www.npmjs.com/package/simple-hackathon-ops-mcp) (npm) | 가장 최근에 출판한 버전. 1.0 전이라 이전 버전에는 따로 수정판을 내지 않고 고친 새 버전을 냅니다. |
| 신청 폼 [`packages/forms`](packages/forms) (사이트와 Apps Script) | main. npm으로 나가지 않으므로 고친 파일을 받아 각자 다시 배포합니다. |
| 그 밖의 코드(`packages/core`, 예제, workflow) | main |

## 취약점 신고

공개 이슈나 PR에 쓰지 말고 GitHub의 private vulnerability reporting으로 알려 주세요. 저장소의 Security 탭에서 Report a vulnerability를 누르거나 [새 보안 신고](https://github.com/forreal03/SimpleHackathon/security/advisories/new)를 엽니다. 신고 내용은 저장소 관리자에게만 보입니다.

신고에는 영향받는 버전이나 커밋, 재현 방법, 어떤 피해가 생기는지를 적어 주세요. 실제 참가자 정보, 토큰, 시트·Drive ID 같은 값은 넣지 말고 `example.com` 같은 가짜 값으로 바꿔 주세요.

확인한 내용과 처리 계획은 같은 신고 화면에서 답합니다. 고친 버전이 나오면 advisory를 공개하고 CHANGELOG에 적습니다. 잘못 출판한 버전은 지우지 않고 deprecate한 뒤 patch 버전을 냅니다. 비밀 값이 새어 나갔으면 그 값을 바꾸거나 폐기하는 일을 먼저 합니다([SPEC 18.4](docs/SPEC.md#184-릴리스-절차)).

## 범위

이 저장소의 코드와 출판한 npm 패키지, 공개 데모 페이지가 대상입니다. 각 대회가 따로 배포한 Apps Script와 시트의 공유 설정, GitHub organization 설정은 그 대회 운영진이 관리합니다. 다만 이 키트의 기본값이나 안내 때문에 생긴 문제라면 신고해 주세요.
