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
