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

처음 쓴 대회는 [ENDPoinT 2026](https://2026endpoint.github.io)(서울과학기술대학교 컴퓨터공학과 해커톤)입니다.

## 한눈에 보기

키트를 쓰는 사람은 셋입니다. 참가자는 대회 사이트에서 신청하고 운영진은 Claude와 대화하며 대회를 운영합니다. 심사위원은 GitHub에서 팀이 만든 결과물을 봅니다.

| 누가 | 어디서 | 무엇으로 | 하는 일 |
| --- | --- | --- | --- |
| 참가자 | 대회 사이트(GitHub Pages) | 웹 브라우저와 Google 계정 | 공고 보기, 참가 신청, 내 신청 확인·수정·취소, 선발 결과 보기 |
| 운영진 | Claude Code, Claude Desktop | MCP 서버 `simple-hackathon-ops-mcp`에 말로 요청 | 대회 열기, 선발, 팀과 저장소 만들기, 공지, 마감, 점검 |
| 운영진 | 내 PC의 브라우저, 대회 Google 시트 | 설정 마법사, 현황판, 시트 메뉴 | GitHub와 Google 연결, 진행 상황 보기, 신청 기록 보기 |
| 심사위원·멘토 | GitHub | 팀 저장소 읽기 권한 | 팀의 코드와 README 보기. 점수 입력 화면은 0.5.0부터 예정 |

GitHub, 시트, 사이트를 바꾸는 일은 언제나 계획 → 승인 → 적용 순서로 일어납니다. Claude가 바뀔 내용을 계획으로 보여 주고 서버가 띄운 승인 창에서 사람이 승인해야 반영됩니다. AI 모델은 이 창에 대신 답할 수 없습니다.

참가자 화면은 [공개 데모](https://forreal03.github.io/SimpleHackathon/)에서 바로 눌러 볼 수 있습니다. 데모 계정으로 신청해 보고 내 신청에서 고치거나 취소할 수 있으며 입력한 내용은 그 브라우저에만 남습니다.

## 어떻게 쓰나요

역할마다 무엇을 어떻게 하는지 화면과 함께 보여 줍니다. 화면과 출력은 가짜 이름과 주소(`example-hack-org`, `example.com`)로 키트를 실제로 돌려 얻은 것이고 길면 일부만 옮겼습니다. 단계마다 자세한 설명은 [사용 안내](docs/usage/README.md)에 있습니다.

### 참가자

참가자는 대회 사이트 하나만 씁니다. 설치할 것은 없고 Google 계정만 있으면 됩니다.

1. **공고 보기.** 홈에서 대회 이름, 일시와 장소, 트랙, 일정, 상, 심사 기준, 자주 묻는 질문을 봅니다. 규칙 페이지에는 참가 규칙과 개인정보 고지가 있습니다.
2. **Google 로그인으로 신청.** "참가 신청하기"를 누르고 Google 계정으로 로그인한 뒤 트랙을 고르고 질문에 답하고 동의 칸에 표시합니다. 사이트가 입력을 바로 검사하고 백엔드가 같은 규칙으로 한 번 더 검사합니다. 카카오톡 같은 앱 안의 브라우저에서는 Google 로그인이 막혀 있어 다른 브라우저로 열라는 안내가 나옵니다.
3. **내 신청에서 확인, 수정, 취소.** 신청하면 내 신청 화면에서 접수 상태와 낸 답을 봅니다. 모집 마감 전에는 답을 고치거나 신청을 취소할 수 있습니다. 운영진이 선발 상태를 바꾸면 같은 화면에 합격, 대기, 불합격이 나옵니다.

![참가자 사이트 홈: 대회 이름, 일시와 장소, 참가 신청 버튼](docs/usage/img/site-home.png)

<p>
  <img src="docs/usage/img/site-apply.png" alt="신청서: 참가 트랙, 기본 정보, 참가 정보, 동의" width="440">
  <img src="docs/usage/img/site-mobile-me.png" alt="휴대전화 폭의 내 신청: 합격, 마감 전 수정, 신청 취소" width="240">
</p>

위 화면은 공개 데모와 같은 데모 모드로 찍었습니다. 실제 대회 사이트에는 데모 계정 버튼 대신 Google 로그인 버튼이 나옵니다. 화면별 설명은 사용 안내의 [참가자: 대회 사이트](docs/usage/README.md#2-참가자-대회-사이트)에 있습니다.

### 운영진

운영진은 Claude Code나 Claude Desktop에 키트의 MCP 서버를 붙이고 Claude에게 말로 시킵니다. 서버는 운영진 PC에서 돌고 대회 GitHub org에는 GitHub App만 설치합니다. 운영진이 직접 만지는 화면은 내 PC에서 열리는 설정 마법사, 대회 Google 시트의 메뉴, 현황판 정도입니다.

**1. 설치와 설정 마법사.** PC에 Node.js 22.13 이상이 있으면 한 줄로 등록합니다. `HACKATHON_OPS_HOME`은 대회 설정과 기록을 둘 폴더입니다.

```bash
claude mcp add simple-hackathon-ops --scope user \
  -e HACKATHON_OPS_HOME=$HOME/hackathon-ops \
  -- npx -y simple-hackathon-ops-mcp@0.4.0
```

"뭐가 아직 안 됐어?"라고 물으면 `setup_status`가 비어 있는 것과 다음 할 일을 알려 줍니다. "GitHub App 만들어줘(org는 example-hack-org)"라고 하면 내 PC에서만 열리는 설정 마법사 링크를 줍니다. 링크는 한 번 쓰거나 15분이 지나면 닫힙니다. GitHub App의 개인 키와 Google 연결 코드는 이 페이지에만 넣으므로 대화에 나오지 않습니다.

<p>
  <img src="docs/usage/img/wizard-github.png" alt="GitHub App 설정 마법사: 새 App 만들기와 이미 있는 App 연결" width="400">
  <img src="docs/usage/img/wizard-google.png" alt="Google 연결 페이지: 참가자 로그인 클라이언트 ID, clasp 로그인, 연결 코드" width="400">
</p>

**2. 대회 만들기.** "새 대회 만들어줘: event_id maker-hack-2027, org example-hack-org"라고 하면 대회 설정 파일 `event.yaml`이 생깁니다. 대회 이름, 일정, 트랙, 신청서 질문, 개인정보 고지는 대화로 고쳐 달라고 하면 됩니다. "구글 쪽 뭐 해야 해?"라고 물으면 `google_preflight`가 사람이 할 단계를 알려 줍니다. 참가자 로그인용 클라이언트 ID 만들기, Apps Script API 켜기, clasp 로그인처럼 Google이 사람에게만 허락하는 일이고 대부분 처음 한 번만 합니다. 그다음 "대회 열어줘"라고 하면 `event_init_plan`이 참가자 사이트 저장소, 대회 시트와 신청을 받는 백엔드, 첫 설정 반영을 한 계획으로 묶습니다.

**3. 계획을 보고 승인.** 바꾸는 일은 모두 계획으로 먼저 나오고 적용하려 하면 서버가 승인 창을 띄웁니다. "대회 열어줘"의 승인 창 문구입니다.

```text
[simple-hackathon-ops] maker-hack-2027 대회의 event_init 계획(pln_6dd1ad8a)을 적용할까요?
바뀌는 것 8건:
- 공개 저장소 example-hack-org/maker-hack-2027를 만들어 대회 사이트로 씁니다.
- GitHub Pages를 켜고 사이트 주소를 바인딩에 적습니다.
- 대회 시트와 묶인 Apps Script 프로젝트 만들기(clasp, 처음에는 약 263 MB 내려받기)
- 백엔드 코드 넣기(키트 0.4.0, 파일 4개, sha256 대조)
- Apps Script 버전 만들기
- 웹 앱으로 배포(실행: 나, 액세스: 모든 사용자)
- 로그인 없이 health 확인(승인 전이면 승인 안내)
- 설정을 시트의 _config와 사이트의 event.json에 처음 씁니다. 그 전에 시트 메뉴 SimpleHackathon › 연결로 승인하고 setup_wizard action google에 연결 코드를 넣어야 합니다.

승인하면 바로 반영됩니다. 이 창은 서버가 직접 띄운 것이라 AI 모델은 대신 답할 수 없습니다.
```

승인하면 사이트와 백엔드를 만들고 시트 권한이 필요한 마지막 단계에서 멈춥니다. 대회 시트에서 메뉴 SimpleHackathon › 연결을 눌러 권한을 허용하고 나온 연결 코드를 설정 마법사에 넣은 뒤 같은 계획을 다시 적용하면 남은 단계만 합니다. 끝나면 참가자 사이트 주소가 나옵니다.

**4. 명단, 선발, 팀, 저장소.** 참가자가 사이트에서 신청하면 대회 시트의 `participants` 탭에 한 줄씩 쌓입니다. "이 사람들 합격으로 바꿔줘"라고 하면 선발 상태를 바꾸는 계획이 나오고 승인하면 참가자의 내 신청 화면에 결과가 나옵니다. 계획에는 이메일을 가려서 싣습니다.

```json
{ "op": "status", "target": "status:accepted", "summary": "1명의 선발 상태를 합격(으)로 바꿉니다: ap***@example.com. 참가자는 /me/에서 봅니다." }
```

팀 편성은 시트의 `teams` 탭에 둡니다. 회의록이 있으면 "이 회의록 결정 반영해줘"라고 해서 이 탭에 쓰게 할 수 있습니다. 그다음 "팀 만들고 초대해줘", "팀별 repo 만들어줘"라고 하면 GitHub org에 팀과 팀마다 private 저장소를 만들고 그 팀에만 쓰기 권한을 줍니다. 조장은 팀 maintainer가 되고 취소했거나 대기·불합격인 신청자는 넣지 않습니다. 마감 때 "전체 잠가줘"라고 하면 저장소를 읽기 전용으로 바꾸고 제출 태그를 남깁니다.

**5. 공지.** "모집 시작 공지 올려줘"라고 하면 참가자 사이트의 공지 페이지에 글을 올리는 계획이 나옵니다. 메일은 보내지 않습니다. "남은 공지 초안 만들어줘"라고 하면 일정에서 마감 전 안내 같은 공지 초안과 올릴 시각을 만들어 줍니다.

```json
{ "post_at": "2026-12-30T01:00:00.000Z", "title": "제출 마감 3일 전입니다", "body": "결과물 제출은 1월 2일 (토) 오전 10:00에 마감합니다." }
```

**6. 현황판.** "지금 상황 어때?"라고 하면 팀, 조장, 저장소 권한, 잠금, 마감까지 남은 시간을 요약합니다. "현황판 만들어줘"라고 하면 같은 내용을 HTML 파일 하나(`status.html`)로 만들어 줍니다. 그대로 열거나 다른 운영진에게 보낼 수 있고 GitHub에서 아무것도 바꾸지 않습니다. 점검 결과마다 무엇이 문제인지, 왜 중요한지, 어떻게 고치는지를 적습니다.

![현황판: 요약 칸, 지금 할 일, 트랙별 마감](docs/usage/img/status-board.png)

대회가 끝나면 "보관하고 멘토 권한 회수", "개인정보 정리"라고 해서 마무리합니다. 단계별 설명과 출력은 사용 안내의 [운영진: Claude Code에서 대화로 운영](docs/usage/README.md#1-운영진-claude-code에서-대화로-운영)에 있습니다.

### 심사위원

심사위원이 하는 일은 0.4.0에서 되는 것과 0.5.0부터 예정인 것으로 나뉩니다. 0.4.0에서는 GitHub에서 팀 저장소를 읽기 전용으로 열어 결과물을 보고 점수를 넣는 화면은 아직 없습니다. 멘토도 같은 방식으로 권한을 받고 담당 팀의 저장소만 봅니다.

#### 0.4.0에서 하는 일

1. **GitHub 초대 수락.** 운영진이 "@judge-example를 심사위원으로 등록해줘"라고 하고 권한 반영 계획을 승인하면 GitHub가 심사위원에게 저장소 초대를 보냅니다. 아래는 운영진이 본 승인 창의 실제 문구입니다.

   ```text
   [simple-hackathon-ops] maker-hack-2027 대회의 reviewers 계획(pln_f9d6ac8f)을 적용할까요?
   바뀌는 것 3건:
   - Give @judge-example read access to Team01
   - Give @judge-example read access to Team02
   - Give @judge-example read access to Team11

   경고:
   - Each person must accept the GitHub invitation (email or github.com/notifications) before the links work.

   승인하면 바로 반영됩니다. 이 창은 서버가 직접 띄운 것이라 AI 모델은 대신 답할 수 없습니다.
   ```

   심사위원은 초대 메일이나 github.com/notifications에서 초대를 수락하면 저장소를 볼 수 있습니다. org 멤버가 아니라 저장소마다 초대된 외부 협업자이고 권한은 읽기로 고정이라 설정으로도 올릴 수 없습니다. 심사위원은 기본으로 대회의 모든 private 팀 저장소를 보고 멘토는 담당 팀의 저장소만 봅니다.
2. **결과물 보기.** 팀 저장소의 코드, README, 커밋 기록을 GitHub에서 봅니다. 마감 때 운영진이 잠그면 저장소가 읽기 전용이 되고 마감 시점을 가리키는 제출 태그(`submission-<대회 ID>`)가 남으므로 그 태그의 코드를 보면 됩니다. 운영진이 `integrity_check` add-on을 켰다면 `repo_activity`가 마감 이후 push와 force push를 짚어 줍니다. 이 기록은 판정이 아니라 심사위원이 확인할 곳을 알려 주는 참고 자료입니다.
3. **점수 전달.** 심사 기준과 비중은 대회 설정에 있고 참가자 사이트 홈에도 공개됩니다. 0.4.0에는 점수를 받는 화면이 없어서 점수를 모으는 방법은 운영진이 정합니다. 운영진은 모은 점수를 `event_plan`의 표본(`sample`)으로 넣어 설정의 기준과 식대로 팀별 점수와 순위, 상을 미리 계산해 볼 수 있습니다. 이 계산은 아무것도 공개하지 않습니다.

공개 데모의 홈에는 상과 심사 기준이 이렇게 나옵니다. 기준과 비중은 대회 설정에서 정합니다.

<img src="docs/usage/img/site-criteria.png" alt="공개 데모 홈의 상과 심사 기준" width="480">

점수 계산은 새 대회 양식 그대로인 maker-hack-2027(기준 네 개, 25점씩)에 심사위원 두 명(`j1`, `j2`)이 세 팀을 채점한 표본을 넣어 돌렸습니다. 표본은 심사위원과 팀마다 한 줄이고 이름이나 이메일 대신 id를 씁니다.

```json
{ "judge": "j1", "team": "team01", "scores": { "idea": 20, "done": 18, "ux": 21, "arch": 17 } }
```

실제 결과의 일부입니다. 팀 점수는 심사위원 점수의 평균이고 순위는 트랙마다 매깁니다.

```text
"publishable": true,
"teams": [
  { "id": "team02", "track": "assignment", "rank": 1, "score": 80, "judges": 2, … },
  { "id": "team01", "track": "assignment", "rank": 2, "score": 77.5, "judges": 2, … },
  { "id": "team11", "track": "hackathon", "rank": 1, "score": 84.5, "judges": 2, … }
]
```

#### 0.5.0부터 예정인 것

심사위원 링크와 점수 입력, 결과 화면은 0.5.0부터 예정입니다(SPEC [17장](docs/SPEC.md#17-마일스톤과-릴리스)의 M4). SPEC의 계획에서는 운영진이 심사위원마다 링크를 발급하고 심사위원은 그 링크로 들어가 배정된 팀만 채점하며 점수는 항목마다 자동 저장됩니다. 운영진은 심사 진행 현황과 결과 미리보기(팀별 점수 내역, 순위, 동점, 미채점 경고)를 보고 결과를 확정한 뒤 공개 시각을 정하고 참가자 사이트에는 그 시각이 지나야 결과가 나옵니다. 지금 되는 일은 사용 안내의 [심사와 결과](docs/usage/README.md#18-심사와-결과)와 MCP 서버 안내의 [판정 엔진](packages/mcp#판정-엔진)에 있습니다.

## 들어 있는 것

![운영진은 Claude에서 MCP 서버를 쓰고 계획을 승인합니다. 서버에는 판정 엔진이 들어 있으며 GitHub, Apps Script, 대회 시트, 로컬 기록을 다룹니다. 참가자는 사이트에서 Google 로그인으로 신청하고 심사위원과 멘토는 GitHub 팀 저장소를 읽기 전용으로 봅니다.](docs/images/architecture.svg)

| 폴더 | 무엇 | 스택 |
| --- | --- | --- |
| [`packages/mcp`](packages/mcp) | MCP 서버 [`simple-hackathon-ops-mcp`](https://www.npmjs.com/package/simple-hackathon-ops-mcp). 팀·repo 생성, 조장 maintainer, 마감 잠금·풀기, 멘토·심사위원 읽기 권한, 앱 설치 요청 판정, 일정 토글. npm에는 0.2.0부터 런타임 의존성 없는 파일 하나로 나갑니다. 0.3.0은 도구를 14개로 묶고 판정 엔진을 쓰는 `event_get`·`event_plan`·`decisions_plan`·`plan_apply`, 준비 상태를 보는 `setup_status`, GitHub App 마법사(`setup_wizard` action github), 두 모드를 더합니다. 0.4.0은 대회 시트와 Apps Script 백엔드를 만들고 올리는 `google_preflight`·`backend_plan`·`event_init_plan`, 공지 `notice_plan`, 백엔드와 revision 점검(`doctor` section backend·drift)을 더해 기본 도구가 16개입니다([도구 표](packages/mcp#도구-16개)) | TypeScript, Node.js 22.13+, MCP SDK, zod, fetch GitHub 클라이언트, node:sqlite, esbuild(단일 파일 번들) |
| [`packages/core`](packages/core) | 판정 엔진. 설정 상속·병합·검사(V1–V8, V10–V24), 점수(가중합 기본 + 선택 수식), 순위·상 배분, 부문 판정, `event.json` 생성과 `simple-hackathon check`/`build` CLI. 같은 소스를 백엔드용 `rules.gs.js`, 사이트용 `rules.min.js`, 시험용 `engine.gs.js`로도 빌드하고 MCP 서버 번들에도 들어갑니다. 설계는 [`docs/design/core-engines.md`](docs/design/core-engines.md) | TypeScript, zod, yaml, esbuild |
| [`packages/backend`](packages/backend) | 범용 Apps Script 백엔드. 대회별 코드 없이 시트의 `_config` 탭을 읽고 참가자 신청과 선발 상태를 시트에 둡니다. 0.4.0부터 npm 패키지에 들어가고 MCP 서버가 clasp로 배포합니다. Google 계정 없이 도는 시험 하니스가 함께 있습니다 | Google Apps Script |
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
     -- npx -y simple-hackathon-ops-mcp@0.4.0
   ```
   0.2.0부터 서버는 런타임 의존성이 없는 파일 하나라서 `npx`가 tarball 하나만 받습니다. 그 전 판인 0.1.0은 런타임 의존성 8개를 함께 설치합니다. 예시처럼 정확한 버전을 적어 고정하기를 권합니다([버전 고정](packages/mcp#1-nodejs-2213-이상)).
3. **Google 백엔드**(0.4.0부터): "구글 쪽 뭐 해야 해?"라고 물으면 `google_preflight`가 사람이 할 단계(참가자 로그인 클라이언트 ID, Apps Script API 켜기, clasp 로그인, 시트 메뉴 "연결")를 알려 줍니다. 이어서 "대회 열어줘"라고 하면 사이트 저장소, 대회 시트와 백엔드, 첫 설정을 한 계획으로 만듭니다. 자세한 단계는 [Google 백엔드와 참가자 로그인](packages/mcp#3-google-백엔드와-참가자-로그인)에 있습니다.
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
