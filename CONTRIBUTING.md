# Contributing

고맙습니다. 이슈와 PR 모두 환영합니다.

## 준비

```bash
npm install        # 루트에서. Node.js 22.22.2 이상(22.x), 24.15 이상(24.x) 또는 26 이상
npm test
npm run typecheck
```

- 판정 엔진과 `simple-hackathon` CLI는 `packages/core`, MCP 서버는 `packages/mcp`, 참가자 사이트는 `packages/site`, 신청 백엔드는 `packages/backend`에 있습니다.
- 테스트는 GitHub과 Google을 실제로 부르지 않습니다. MCP는 `packages/mcp/test/fake-gh.ts`의 메모리 GitHub과 `test/fake-clasp.mjs`의 가짜 clasp를 씁니다. 백엔드는 `packages/backend/test/harness/`의 가짜 Apps Script(`.gs` 파일을 Node `vm`에서 돌림)에서 시험하고 MCP와 사이트의 시험은 이 하니스를 `packages/backend/test/fake-webapp.mjs`로 웹 앱처럼 띄워 씁니다. 새 기능에는 테스트를 같이 넣어 주세요.

## 키트 시험 계정

저장소의 시험은 Google을 부르지 않습니다. 실제 Google로 확인하는 일(SPEC 8.7의 실험, M3 M 단계의 리허설)은 키트 전용 Google 계정인 "키트 시험 계정"으로 합니다(SPEC 19.2). 그 계정의 주소, 스크립트·시트·배포 ID, OAuth 클라이언트 ID와 비밀, 토큰은 저장소, 커밋, 보고서에 넣지 않습니다. 실제 응답을 남길 때는 `packages/backend/test/fixtures/google-real.json`처럼 자리표시 값으로 바꿉니다.

자격과 설정은 모두 저장소 밖에 둡니다.

- clasp 로그인: clasp 3.4.1이 만드는 `~/.clasprc.json`(권한 600)
- 시험 백엔드와 참가자 로그인 클라이언트의 주소·ID: `~/.simplehackathon-kit/kit-google.json`(폴더 권한 700, `SHK_KIT_HOME`으로 바꿀 수 있음)
- 비밀: macOS 키체인 서비스 `simplehackathon-kit-test`의 `operator-key`, `operator-id`, `participant-client-secret`, `participant-refresh-token`
- 기록: `~/.simplehackathon-kit/logs/`

저장소 안에서 이 계정을 가리킬 파일이 필요하면 git이 무시하는 `.local/`에 둡니다. brand scan과 커밋은 git이 추적하는 파일만 보므로 이 폴더는 올라가지 않습니다.

clasp 로그인은 PC마다 한 번 합니다. clasp는 동의 주소를 macOS `open`으로 기본 브라우저에 엽니다. 시험 계정이 로그인된 브라우저 프로필에서 열려면 주소를 파일에 적기만 하는 대역 `open`을 PATH 앞에 둡니다.

```bash
# ~/.simplehackathon-kit/noopen/open: 받은 http 주소를 urls.txt에 적고 끝나는 셸 스크립트(실행 권한)
PATH="$HOME/.simplehackathon-kit/noopen:$PATH" npx -y @google/clasp@3.4.1 login
```

그다음 `~/.simplehackathon-kit/noopen/urls.txt`의 주소를 시험 계정 프로필에서 열어 허용합니다. U7 관찰은 `node scripts/google-health-log.mjs`를 하루 한 번 돌려 `logs/u7-health.jsonl`에 쌓습니다.

M3의 완료 조건(실제 Google 계정으로 신청까지 e2e)은 `npm run rehearsal:google`이 확인합니다(SPEC 17장 M3 M 단계). 빌드한 MCP 번들을 MCP 클라이언트로 띄워 운영자처럼 부르고 계획은 스스로 승인합니다. 상시 리허설 백엔드를 `backend_plan` upgrade로 이번 빌드로 올리고 `event_plan`으로 시트 `_config`와 리허설 사이트 `event.json`을 같은 revision으로 쓴 뒤 Pages 반영을 기다립니다. 이어서 키체인의 refresh token으로 받은 실제 ID 토큰으로 신청, 내 상태, 수정, 취소를 보내고 `participants_plan`으로 선발 상태를 바꾼 다음 `doctor`의 backend, drift, roster를 봅니다. 작업 폴더는 `~/.simplehackathon-kit/rehearsal/home/`이고 한 번 돌 때마다 `logs/rehearsal-google.jsonl`에 주소, ID, 이메일을 자리표시 값으로 바꾼 한 줄을 남깁니다. CI에서는 돌지 않습니다.

새 백엔드 만들기는 사람의 권한 승인이 끼므로 두 번에 나눕니다. `npm run rehearsal:google -- --create`가 새 작업 폴더에서 `backend_plan` create를 적용하고 승인 전 응답(HTTP 403)까지 확인한 뒤 새 시트 주소를 터미널에만 찍습니다. 그 시트의 메뉴 SimpleHackathon › 연결로 승인하고 코드를 받으면 `npm run rehearsal:google -- --connect <작업 폴더> <코드>`가 마법사 페이지에 코드를 넣고 `doctor`로 확인합니다. 확인이 끝난 시트는 시트 편집기의 파일 › 휴지통으로 이동으로 지웁니다. 키트 시험 계정으로 `drive.google.com`을 열면 Google이 전화 인증을 요구하므로 Drive 화면은 쓰지 않습니다. 인증 화면이 나오면 멈추고 소유자에게 알립니다.

Tier 0 템플릿(SPEC 8.2, Q4)은 키트 시험 계정에 있습니다. `npm run rehearsal:google -- --template`이 처음에는 템플릿 시트를 만들어 그 ID를 `kit-google.json`의 `tier0`에 적고 그다음부터는 이번 빌드의 `dist/backend/` 파일을 넣어 `clasp pull`로 되읽어 맞춰 봅니다. 사본은 원본 프로젝트의 지금 파일을 가져가므로 출판할 버전으로 빌드한 뒤 태그 push 전에 한 번 돌립니다(CLAUDE.md 릴리스). 템플릿은 2026-12-06 소유자 승인으로 "링크가 있는 모든 사용자, 뷰어"로 공개했고 그 `/copy` 주소가 `packages/mcp/src/google/preflight.ts`의 `TIER0_TEMPLATE_URL`에 있습니다. 이 스크립트는 공유 설정을 바꾸지 않습니다. 원본에는 빈 탭 하나와 키트 코드만 두고 데이터를 넣지 않습니다. Tier 0 경로는 사람이 템플릿의 `/copy` 링크로 사본을 만드는 데서 시작합니다. 사본 편집기에서 배포 › 새 배포로 웹 앱을 배포해 권한을 허용합니다. 사본의 메뉴 SimpleHackathon › 연결로 코드를 받은 뒤 `npm run rehearsal:google -- --tier0 <웹 앱 주소> <코드>`로 확인합니다. 새 작업 폴더의 대회가 마법사 페이지로 주소와 코드를 넣고 `doctor`가 sha256과 서명 요청을 봅니다.

## 커밋 규칙

규칙의 기준은 `docs/SPEC.md` 18.5입니다. `npm install`이 저장소의 git hook(`.githooks/`)을 켜서 아래를 커밋과 push 때마다 검사합니다.

- 커밋 메시지는 영어로 씁니다. 첫 줄은 `area: summary` 꼴입니다. area는 `core`, `mcp`, `forms`, `site`, `backend`, `docs`, `examples`, `ci`, `build`, `test`, `chore`, `release` 가운데 하나입니다(`scripts/check-commit-msg.mjs`의 `AREAS`). 요구사항 ID가 있으면 같이 적습니다(예: `core: add team quantifier (DIV-3)`). `area(scope): summary`(scope는 영문 소문자·숫자·`-`)와 area 없이 `요구사항 ID: summary`(예: `DIV-3: add team quantifier`)도 됩니다. git이 만드는 merge, revert, `fixup!`·`squash!`·`amend!` 커밋은 첫 줄을 검사하지 않습니다.
- summary는 영어 명령형으로 쓰고 소문자로 시작하며 마침표 없이 72자 이내입니다(예: `docs: align SPEC test-account decision with chapter 17`). 이 summary 규칙은 hook이 검사하지 않으므로 직접 지켜 주세요.
- 본문이 필요하면 첫 줄 다음에 빈 줄을 두고 무엇을 왜 바꿨는지 영어로 씁니다. 메시지에 이메일 주소를 넣지 않습니다. noreply 주소(`noreply@anthropic.com`, `…@users.noreply.github.com`)와 `example.com` 같은 예시 도메인만 예외입니다.
- Claude Code 안에서(`CLAUDECODE=1`) 만든 커밋은 마지막 문단에 `Co-Authored-By: Claude … <noreply@anthropic.com>`가 없으면 막힙니다.
- push 전에 brand scan(`node scripts/brand-scan.mjs`), 대회 값 lint(`node scripts/runtime-lint.mjs`), `npm run typecheck`, `npm test`, `npm run build`, `npm run smoke`가 통과해야 합니다(`.githooks/pre-push`). 검사는 작업 트리에서 돌므로, push할 커밋을 체크아웃하고 커밋하지 않은 변경이 없을 때만 push가 됩니다.
- PR의 커밋 메시지와 PR 제목(squash merge 때 main 커밋의 첫 줄이 됩니다)은 CI(`commits` job)가 다시 검사합니다.

## 지켜 주세요

- **개인정보를 올리지 마세요.** 이슈, PR, 테스트 데이터에 실제 참가자 이름·이메일·연락처·시트 주소를 넣지 않습니다. 작업 폴더 `workspace/`는 git에서 빠져 있습니다.
- GitHub을 바꾸는 기능은 계획(plan) → 확인 → 적용(apply) 흐름을 따르고 다시 실행해도 같은 결과가 나와야 합니다.
- 참가자가 쓴 글자(브랜치 이름, 파일 경로, README)는 데이터로 다룹니다. 도구 응답에 넣을 때는 `untrusted()`로 정리합니다.
- 보안 문제는 공개 이슈 대신 저장소 관리자에게 먼저 알려 주세요.
