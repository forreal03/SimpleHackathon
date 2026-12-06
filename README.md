# SimpleHackathon-ops

해커톤 운영 오픈소스 키트입니다. 참가자 사이트에서 신청을 받고 MCP 서버로 GitHub org를 운영합니다.
운영진은 Claude에게 말로 시킵니다. GitHub을 바꾸는 일은 항상 "계획 → 확인 → 적용" 순서로만 일어납니다.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.13%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](packages/mcp)
[![MCP](https://img.shields.io/badge/Model%20Context%20Protocol-server-7c5cff)](https://modelcontextprotocol.io)
[![Google Apps Script](https://img.shields.io/badge/Google%20Apps%20Script-backend-4285F4?logo=google&logoColor=white)](packages/backend)
[![GitHub Pages](https://img.shields.io/badge/GitHub%20Pages-form-222222?logo=github&logoColor=white)](https://forreal03.github.io/SimpleHackathon/)
[![npm](https://img.shields.io/badge/npm-simple--hackathon--ops--mcp-CB3837?logo=npm&logoColor=white)](https://www.npmjs.com/package/simple-hackathon-ops-mcp)

![SimpleHackathon-ops architecture and stack](docs/images/architecture.svg)

처음 쓴 대회는 [ENDPoinT 2026](https://2026endpoint.github.io)(서울과학기술대학교 컴퓨터공학과 해커톤)입니다.

## 들어 있는 것

| 폴더 | 무엇 | 스택 |
| --- | --- | --- |
| [`packages/mcp`](packages/mcp) | MCP 서버 [`simple-hackathon-ops-mcp`](https://www.npmjs.com/package/simple-hackathon-ops-mcp). 팀·repo 생성, 조장 maintainer, 마감 잠금·풀기, 멘토·심사위원 읽기 권한, 앱 설치 요청 판정, 일정 토글. npm에는 0.2.0부터 런타임 의존성 없는 파일 하나로 나갑니다. 0.3.0은 도구를 14개로 묶고 판정 엔진을 쓰는 `event_get`·`event_plan`·`decisions_plan`·`plan_apply`, 준비 상태를 보는 `setup_status`, GitHub App 마법사(`setup_wizard` action github), 두 모드를 더합니다. 0.4.0(아직 출판 전)은 대회 시트와 Apps Script 백엔드를 만들고 올리는 `google_preflight`·`backend_plan`·`event_init_plan`, 공지 `notice_plan`, 백엔드와 revision 점검(`doctor` section backend·drift)을 더해 기본 도구가 16개입니다([도구 표](packages/mcp#도구-16개)) | TypeScript, Node.js 22.13+, MCP SDK, zod, fetch GitHub 클라이언트, node:sqlite, esbuild(단일 파일 번들) |
| [`packages/core`](packages/core) | 판정 엔진. 설정 상속·병합·검사(V1–V8, V10–V24), 점수(가중합 기본 + 선택 수식), 순위·상 배분, 부문 판정, `event.json` 생성과 `simple-hackathon check`/`build` CLI. 같은 소스를 백엔드용 `rules.gs.js`, 사이트용 `rules.min.js`, 시험용 `engine.gs.js`로도 빌드하고 MCP 서버 번들에도 들어갑니다. 설계는 [`docs/design/core-engines.md`](docs/design/core-engines.md) | TypeScript, zod, yaml, esbuild |
| [`packages/backend`](packages/backend) | 범용 Apps Script 백엔드. 대회별 코드 없이 시트의 `_config` 탭을 읽고 참가자 신청과 선발 상태를 시트에 둡니다. 0.4.0(아직 출판 전)부터 npm 패키지에 들어가고 MCP 서버가 clasp로 배포합니다. Google 계정 없이 도는 시험 하니스가 함께 있습니다 | Google Apps Script |
| [`packages/site`](packages/site) | 참가자 사이트. 대회 안내, 규칙, 공지, 신청서와 내 신청을 `event.json`과 문자열 표로 그립니다. [공개 데모](https://forreal03.github.io/SimpleHackathon/)의 데모 계정과 신청 내역은 브라우저 안에서만 쓰입니다 | HTML·CSS·JS(빌드 없음) |
| [`examples`](examples) | 가짜 데이터 예제 두 개: 두 트랙 reference case(`reference-2track`)와 사내 해커톤(`company-internal`) | YAML |
| [`config`](config) | 대회 설정 양식, 앱 정책, 팀 README 양식, 환경 변수 목록 | YAML |
| [`docs`](docs) | 그림과 문서 | |

## 빠른 시작

1. **참가자 화면 보기**. [공개 데모](https://forreal03.github.io/SimpleHackathon/)에서 대회 안내와 신청 흐름을 살펴볼 수 있습니다. 대회 설정과 로컬 실행 방법은 [참가자 사이트 안내](packages/site)에 있습니다.
2. **MCP 연결**: GitHub App을 만들어 대회 org에 설치하고 Claude Code나 Claude Desktop에 서버를 등록합니다.
   ```bash
   claude mcp add simple-hackathon-ops --scope user \
     -e HACKATHON_OPS_HOME=$HOME/hackathon-ops \
     -e GITHUB_APP_ID=123456 -e GITHUB_APP_PRIVATE_KEY_PATH=/path/to/key.pem \
     -- npx -y simple-hackathon-ops-mcp@0.3.0
   ```
   0.2.0부터 서버는 런타임 의존성이 없는 파일 하나라서 `npx`가 tarball 하나만 받습니다. 그 전 판인 0.1.0은 런타임 의존성 8개를 함께 설치합니다. 예시처럼 정확한 버전을 적어 고정하기를 권합니다([버전 고정](packages/mcp#1-nodejs-2213-이상)).
3. **Google 백엔드**(0.4.0부터 예정): "구글 쪽 뭐 해야 해?"라고 물으면 `google_preflight`가 사람이 할 단계(참가자 로그인 클라이언트 ID, Apps Script API 켜기, clasp 로그인, 시트 메뉴 "연결")를 알려 줍니다. 이어서 "대회 열어줘"라고 하면 사이트 저장소, 대회 시트와 백엔드, 첫 설정을 한 계획으로 만듭니다. 자세한 단계는 [Google 백엔드와 참가자 로그인](packages/mcp#3-google-백엔드와-참가자-로그인)에 있습니다.
4. **운영**: "새 대회 만들어줘, 명단은 이 시트로" → "명단 확인해줘" → "팀 만들고 초대해줘" → "마감 잠가줘"처럼 말합니다. 바뀔 목록을 먼저 보여 주고 확인한 뒤에만 적용합니다. 자세한 흐름은 [`packages/mcp`](packages/mcp#대회-흐름)에 있습니다.

운영진, 참가자, 개발자가 키트를 쓰는 방법은 화면 캡처와 실제 출력을 곁들인 [사용 안내](docs/usage/README.md)에 차례로 정리했습니다.

## 지키는 것

- GitHub 변경은 계획을 먼저 보여 주고 사람이 승인해야 적용됩니다. 클라이언트가 MCP elicitation을 지원하면 서버가 승인 창을 사람에게 직접 띄웁니다. 지원하지 않으면 확인 코드로 받되 사람의 승인을 확인하지 못했다고 결과와 감사 기록에 남깁니다. 그사이 상황이 바뀌면 적용하지 않습니다.
- 참가자가 다른 팀 코드를 볼 수 없게 합니다. 멘토·심사위원은 읽기만, 마감 전에는 public 전환을 막습니다.
- 명단은 읽기만 하고 도구 응답에 이메일을 내보내지 않습니다. 대회가 끝나면 로컬 기록의 개인정보를 지웁니다.
- 설정으로 끌 수 없는 규칙(locked invariants, SPEC 15.1)은 규칙마다 위반을 시도하는 시험(`packages/*/test/locked-invariants.test.ts`)으로 릴리스마다 확인합니다.
- 앱 승인과 2FA 강제처럼 GitHub이 API를 열어 두지 않은 일은 사람이 GitHub 화면에서 합니다. 도구는 판단 근거와 링크를 줍니다.

## 개발

```bash
npm install          # 저장소 루트에서 (npm workspaces)
npm test             # core, MCP, 백엔드, 사이트 테스트
npm run typecheck
npm run build
npm run smoke        # 빌드된 CLI로 예제를 검사·빌드하고, MCP 서버 번들을 실제 MCP 클라이언트로 띄워 확인
                     # (node_modules 없는 복사본으로도), npm 출판물(의존성 0, 크기, 파일 목록, 라이선스) 검사
npm run smoke:e2e    # 빌드된 MCP 번들의 end-to-end 시험(승인 경로, 설정 마법사, npm pack 설치본)
```

```
.
├── packages/
│   ├── core/       판정 엔진과 simple-hackathon CLI (설정 검사·빌드, 점수·순위·부문)
│   ├── mcp/        MCP 서버 (npm: simple-hackathon-ops-mcp)
│   ├── backend/    신청 처리 (Google Apps Script)
│   └── site/       참가자 사이트 (GitHub Pages)
├── examples/       설정 예제 (profile + event, 값은 가짜)
├── config/         설정 양식 (event.example.yaml, app-policy.yaml, …)
├── docs/           사양·설계 문서와 그림 (SPEC.md, design/core-engines.md, images/)
└── workspace/      내 대회 설정과 기록 (git 제외)
```

기여 방법은 [CONTRIBUTING.md](CONTRIBUTING.md)를 보세요.

## License

[MIT](LICENSE)
