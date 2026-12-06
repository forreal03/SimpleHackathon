# 사용 안내

SimpleHackathon-ops를 처음 보는 사람이 키트를 어떻게 쓰는지 화면과 실제 출력으로 따라가는 안내입니다. 키트를 쓰는 방법은 셋입니다. 운영진은 Claude Code 같은 MCP 클라이언트에 서버를 붙여 대화로 대회를 운영하고 참가자는 대회 사이트에서 신청합니다. 설정 파일을 git으로 직접 관리하고 싶은 사람은 개발자 모드와 CLI를 씁니다.

이 안내는 0.4.0을 기준으로 씁니다. Google 백엔드, 대회 열기(`event_init_plan`), 선발 상태, 공지(`notice_plan`)는 0.4.0에서 새로 들어왔습니다([CHANGELOG](../../CHANGELOG.md)). 도구별 자세한 설명은 [MCP 서버 안내](../../packages/mcp/README.md)에 있고 이 문서는 흐름을 보여 주는 데 집중합니다.

## 한눈에 보기

| 누가 | 어디서 | 무엇으로 | 하는 일 |
| --- | --- | --- | --- |
| 운영진 | Claude Code, Claude Desktop | MCP 서버 `simple-hackathon-ops-mcp`(기본 도구 16개, add-on을 켜면 18개) | 대회 열기, 명단과 선발, 팀·repo, 공지, 마감, 점검 |
| 운영진 | 내 PC의 브라우저(`127.0.0.1`) | 설정 마법사 | GitHub App 만들기·연결, 참가자 로그인 클라이언트 ID, 시트 연결 코드 |
| 운영진 | 대회 Google 시트 | 시트 메뉴 SimpleHackathon › 연결 | 백엔드 권한 승인, 신청 기록 보기 |
| 운영진 | 브라우저 | 현황판 `status.html` | 팀, 조장, 권한, 잠금, 점검 결과를 한 장으로 보기 |
| 운영진 | GitHub 화면 | GitHub App 설치, 앱 설치 요청 승인, 2FA 강제 | API가 열려 있지 않아 사람이 하는 일 |
| 참가자 | 대회 사이트(GitHub Pages) | Google 계정 로그인 | 안내 보기, 신청, 내 신청 수정·취소, 선발 상태 확인 |
| 멘토·심사위원 | GitHub | 담당 팀 repo 읽기 권한 | 팀 코드 보기 |
| 개발자 | 터미널과 git | `simple-hackathon` CLI, `export --dev` | 설정 파일을 직접 고치고 검사하고 리뷰하기 |

GitHub를 바꾸거나 시트와 사이트에 쓰는 일은 언제나 계획 → 승인 → 적용 순서로만 일어납니다. 승인은 사람이 하고 AI 모델은 대신 답할 수 없습니다(아래 "계획, 승인, 적용").

## 1. 운영진: Claude Code에서 대화로 운영

### 1.1 설치

PC에 Node.js 22.13 이상이 있어야 합니다. 서버는 운영진 PC에서 돌고 대회 org에는 GitHub App만 설치합니다. 대회 설정과 기록을 둘 작업 폴더 하나를 정해 `HACKATHON_OPS_HOME`으로 넘깁니다. GitHub App은 등록한 뒤 설정 마법사로 연결하므로 처음에는 이 값 하나면 됩니다.

npm의 0.4.0을 `npx`로 등록하고 예시처럼 정확한 버전을 적어 고정합니다([버전 고정](../../packages/mcp/README.md#1-nodejs-2213-이상)).

```bash
claude mcp add simple-hackathon-ops --scope user \
  -e HACKATHON_OPS_HOME=$HOME/hackathon-ops \
  -- npx -y simple-hackathon-ops-mcp@0.4.0
```

저장소를 받아 빌드한 번들 파일을 등록할 수도 있습니다.

```bash
git clone https://github.com/forreal03/SimpleHackathon.git && cd SimpleHackathon
npm install && npm run build        # packages/mcp/dist/index.js 하나가 서버입니다
claude mcp add simple-hackathon-ops --scope user \
  -e HACKATHON_OPS_HOME=$HOME/hackathon-ops \
  -- node "$PWD/packages/mcp/dist/index.js"
```

저장소에서 빌드할 때는 루트 `package.json`의 `engines`대로 Node 22.22.2 이상(22.x), 24.15 이상(24.x) 또는 26 이상을 씁니다. Claude Desktop 설정과 환경 변수 전체는 [MCP 클라이언트에 등록](../../packages/mcp/README.md#5-mcp-클라이언트에-등록)에 있습니다.

등록한 뒤 Claude Code에서 "뭐가 아직 안 됐어?"라고 물으면 `setup_status`가 빈 것과 다음 할 일을 알려 줍니다. 값은 보여 주지 않습니다. 빈 작업 폴더에서 실제로 돌린 결과의 `next`는 이렇습니다.

```json
"next": [
  "Create or connect the GitHub App: setup_wizard action github (needs the org name). Then install it on the org and run doctor.",
  "Create an event: setup_wizard (action init) with event_id and org."
]
```

### 1.2 GitHub App 연결

"GitHub App 만들어줘(org는 example-hack-org)"라고 하면 `setup_wizard`(action github)가 내 PC에서만 열리는 페이지 링크를 줍니다. 주소는 `http://127.0.0.1:<포트>/<일회용 토큰>/`이고 한 번 쓰거나 15분이 지나면 닫힙니다. 클라이언트가 URL 모드 elicitation을 지원하면 서버가 이 페이지를 바로 열어 달라고 묻습니다.

![GitHub App 설정 마법사 페이지](img/wizard-github.png)

새 App은 "GitHub에서 App 만들기"를 누르고 GitHub 화면에서 이름을 확인하면 만들어지고 이 페이지로 돌아옵니다. 이미 만든 App이 있으면 App ID와 개인 키 파일(.pem)을 넣어 연결합니다. 어느 쪽이든 개인 키는 대화에 나오지 않습니다. App ID는 작업 폴더의 `config.json`에, 개인 키는 OS 키체인(macOS, Linux)이나 권한 0600의 `secrets.env`에 저장됩니다.

![App을 만든 뒤의 안내](img/wizard-github-done.png)

위 화면은 키체인을 끈 시험 환경이라 `secrets.env`에 저장했다고 나옵니다. 안내대로 "example-hack-org에 설치하기"를 눌러 GitHub 화면에서 App을 대회 org에 설치한 뒤 대화로 돌아가 "org 설정 점검해줘"라고 하면 `doctor`가 org 설정과 App 권한을 온라인으로 봅니다. App에 필요한 권한 표는 [GitHub App](../../packages/mcp/README.md#2-github-app)에 있습니다.

### 1.3 대회 만들기

"새 대회 만들어줘: event_id maker-hack-2027, org example-hack-org"라고 하면 `setup_wizard`(action init)가 [`config/event.example.yaml`](../../config/event.example.yaml)로 `events/maker-hack-2027/event.yaml`을 만듭니다. 대회 이름, 일정, 트랙, 신청서 질문, 개인정보 고지는 대화로 고쳐 달라고 하거나(`event_plan`이 계획을 만듭니다) 개발자 모드에서 파일을 직접 고칩니다. `event_get`이 설정을 검사하고 심사 기준의 실효 비중과 일정을 보여 줍니다.

새 설정에는 명단 칸이 없어서 검사할 때 경고 없이 시작합니다. 명단은 1.4에서 만드는 대회 시트로 받습니다(1.6). 실제 결과의 `next`는 이렇습니다.

```json
"next": "Fill in event.name, the schedule, team numbers and the privacy notice in event.yaml (event_get checks it). Then doctor, and event_init_plan: it makes the site, the event sheet and its backend. Applicants sign up on the site and land in the sheet's participants tab; teams and staff go in its teams and staff tabs (decisions_plan)."
```

시트를 만들기 전에는 명단을 읽는 호출(`doctor` section roster, `teams_plan`)만 `event_init_plan`을 먼저 하라고 알려 주고 일정 보기와 org 점검은 그대로 됩니다. 0.3.0에서 만든 대회의 명단 칸(`roster`)은 0.4.0에서 `ROSTER_DEPRECATED` 경고와 함께 읽고 0.5.0에서 없어집니다. 대회 시트에 묶인 대회는 이 칸을 무시합니다.

### 1.4 Google 백엔드와 참가자 로그인

대회마다 Google 시트 하나와 거기 묶인 Apps Script 백엔드가 신청을 받습니다. "구글 쪽 뭐 해야 해?"라고 물으면 `google_preflight`가 이 PC에 맞는 길(Tier)과 사람이 할 단계를 알려 줍니다. PC에 Node와 npx가 있으면 키트가 clasp로 시트와 백엔드를 만드는 Tier 1이고 없거나 Workspace 정책이 막으면 키트의 템플릿 시트를 복사하는 Tier 0입니다. 단계별 화면과 바로가기는 [Google 백엔드와 참가자 로그인](../../packages/mcp/README.md#3-google-백엔드와-참가자-로그인)에 있으니 여기서는 되풀이하지 않습니다.

Tier 1 PC에서 `google_preflight`를 돌린 결과의 일부입니다. clasp 로그인처럼 끝난 단계는 `done: true`로 나옵니다. `template.tier0_url`의 실제 링크는 이 문서에서 가렸습니다.

```json
"recommended_tier": 1,
"ready": true,
"template": { "tier0_url": "<템플릿 링크>", "published": true },
"human_steps": [
  { "step": "Create the participant sign-in OAuth client (Web application) in Google Cloud console, …", "frequency": "once per organization", "done": false },
  { "step": "Turn on Google Apps Script API in the Apps Script user settings.", "frequency": "once per Google account", "done": null },
  { "step": "Run `npx -y @google/clasp@3.4.1 login` in a terminal and allow access in the browser (…)", "frequency": "once per PC", "done": true },
  { "step": "In the event's sheet run the menu SimpleHackathon › 연결, review and allow access, then type the 10-minute connection code into setup_wizard action google.", "frequency": "once per backend, again when its scopes grow", "done": null }
]
```

사람 단계를 마친 뒤 "대회 열어줘"라고 하면 `event_init_plan`이 사이트 저장소, Pages, 시트와 백엔드, 첫 설정 반영을 한 계획으로 묶습니다. 계획을 적용하려 할 때 서버가 띄우는 승인 창의 실제 문구입니다.

```text
[simple-hackathon-ops] maker-hack-2027 대회의 event_init 계획(pln_5a41cf08)을 적용할까요?
바뀌는 것 8건:
- 공개 저장소 example-hack-org/maker-hack-2027를 만들어 대회 사이트로 씁니다.
- GitHub Pages를 켜고 사이트 주소를 바인딩에 적습니다.
- 대회 시트와 묶인 Apps Script 프로젝트 만들기(clasp, 처음에는 약 263 MB 내려받기)
- 백엔드 코드 넣기(키트 0.3.0, 파일 4개, sha256 대조)
- Apps Script 버전 만들기
- 웹 앱으로 배포(실행: 나, 액세스: 모든 사용자)
- 로그인 없이 health 확인(승인 전이면 승인 안내)
- 설정을 시트의 _config와 사이트의 event.json에 처음 씁니다. 그 전에 시트 메뉴 SimpleHackathon › 연결로 승인하고 setup_wizard action google에 연결 코드를 넣어야 합니다.

승인하면 바로 반영됩니다. 이 창은 서버가 직접 띄운 것이라 AI 모델은 대신 답할 수 없습니다.
```

키트 버전이 0.3.0으로 나오는 것은 이 출력을 출판 전 빌드에서 받았기 때문입니다. 그때는 `package.json`의 버전이 아직 0.3.0이었고 npm의 0.4.0에서는 0.4.0으로 나옵니다. 승인하면 앞의 일곱 단계가 끝나고 시트 승인이 필요한 마지막 단계에서 멈춥니다.

```json
"status": "partial",
"failed": {
  "op": "first_revision",
  "error": "The event's backend is not connected on this PC for operator \"demo-operator\". Run setup_wizard action google with event maker-hack-2027 and enter the sheet menu's code."
},
"next": "Fix the cause, then call apply again with the same plan_id (the operator is asked again). Only the remaining changes run."
```

이제 대회 시트에서 메뉴 SimpleHackathon › 연결을 누르고 권한을 허용하면 10분짜리 연결 코드가 나옵니다. "구글 연결 페이지 열어줘"라고 하면 `setup_wizard`(action google)가 아래 페이지를 엽니다. 연결 코드를 넣으면 운영자 키가 이 PC에 저장되고 대화에는 나오지 않습니다. 참가자 로그인용 OAuth 클라이언트 ID도 이 페이지의 1번 칸에 넣으면 `event.yaml`의 `site.google_client_id`에 들어갑니다. Tier 0으로 만든 시트라면 연결 코드 칸 위에 웹 앱 주소 칸이 하나 더 나옵니다.

![Google 연결 페이지](img/wizard-google.png)

연결한 뒤 같은 계획을 다시 적용하면 남은 단계만 합니다.

```json
"status": "done",
"applied": [
  { "op": "first_revision", "target": "revision", "note": "revision 1 written to the sheet and the site; the site is at https://example-hack-org.github.io/maker-hack-2027/" }
]
```

"백엔드 괜찮아?"라고 하면 `doctor`(section backend)가 health, 배포된 코드의 sha256, 빠진 권한, 운영자 키로 서명한 요청을 확인합니다.

```json
"health": { "ok": true, "kit": "0.3.0", "script_id_matches": true, "config_revision": 1, "missing_scopes": [], "setup": true, "operator_keys": true, "self_test": true, "config_error": null },
"sha256": { "kit": "0.3.0", "files": { "Core.gs": "match", "Rules.gs": "match" }, "match": true },
"operator_request": "ok",
"problems": [],
"next": ["The backend is healthy."]
```

### 1.5 계획, 승인, 적용

GitHub, 시트, 사이트를 바꾸는 도구는 이름이 `_plan`으로 끝나고 바뀔 내용만 계획으로 돌려줍니다. 실제로 바꾸는 도구는 `plan_apply` 하나입니다. 계획은 15분 뒤 만료되고 그사이 GitHub나 시트가 바뀌면 적용하지 않습니다. 이미 된 단계는 건너뛰므로 중간에 멈춘 적용은 같은 계획으로 다시 부르면 됩니다.

승인 방법은 클라이언트에 따라 둘입니다. MCP elicitation을 지원하는 클라이언트에서는 위 1.4의 승인 창을 서버가 사람에게 직접 띄우고 계획 결과에 확인 코드를 싣지 않습니다. 지원하지 않는 클라이언트에서는 계획에 확인 코드가 함께 오고 그 코드를 넣어야 적용됩니다. 이때는 모델도 코드를 보므로 사람이 승인했는지 서버가 확인하지 못했다고 결과와 감사 기록에 남깁니다. elicitation이 없는 클라이언트로 `event_plan`을 부른 실제 결과의 일부입니다.

```json
"confirm_code": "EVENT-5645",
"approval": "confirm_code_unverified",
"approval_note": "This client cannot show the server's own approval prompt (MCP elicitation), so the server cannot check that a person approved. The confirm code is visible to the model; pass it only after the operator said yes in this conversation."
```

모든 적용과 승인은 대회 폴더의 `state.db`에 남고 "기록 보여줘"라고 하면 `status`(section audit)로 봅니다.

### 1.6 명단, 선발, 팀, 저장소

대회 시트에 묶인 대회는 명단을 시트에서 읽습니다. 참가자가 사이트에서 신청하면 `participants` 탭에 한 줄씩 쌓이고 팀과 스태프는 `teams`·`staff` 탭에 둡니다. 회의록에서 정한 팀 편성과 심사위원·멘토는 "이 회의록 결정 반영해줘"라고 하면 `decisions_plan`이 결정마다 회의록의 위치와 원문 인용을 붙여 `event.yaml` 수정과 이 탭들에 쓰는 계획을 만듭니다.

선발은 "이 사람들 합격으로 바꿔줘"라고 하면 `participants_plan`(action status)이 계획합니다. 계획과 결과에는 이메일을 가려서 싣습니다.

```json
"changes": [
  { "op": "status", "target": "status:accepted", "summary": "1명의 선발 상태를 합격(으)로 바꿉니다: ap***@example.com. 참가자는 /me/에서 봅니다." }
]
```

GitHub 쪽은 org에 팀과 repo를 만듭니다. 취소했거나 대기·불합격인 신청자는 명단에 넣지 않습니다.

| 말하기 예시 | 도구 |
| --- | --- |
| "명단 확인해줘" | `teams_plan`(action roster_sync), `participants_plan` |
| "팀 만들고 초대해줘" | `teams_plan` → `plan_apply`. 조장은 팀 maintainer가 됩니다 |
| "팀별 repo 만들어줘" | `repos_plan` → `plan_apply`. 트랙별 템플릿으로 private repo를 만들고 그 팀에만 쓰기 권한을 줍니다 |
| "@mentor를 3팀 멘토로 등록해줘" | `repos_plan`(action reviewer_set, reviewers). 멘토·심사위원은 담당 팀 repo만 읽습니다 |
| "해커톤 트랙만 잠가줘", "공개로 바꿔줘" | `repos_plan`(action freeze, visibility) |
| "앱 요청 확인해줘" | `apps_review_plan`(add-on `apps_review`를 켰을 때) |

시점별 전체 흐름은 [대회 흐름](../../packages/mcp/README.md#대회-흐름) 표에 있습니다.

### 1.7 공지

"모집 시작 공지 올려줘"라고 하면 `notice_plan`이 사이트의 `notices.json`에 공지를 커밋하는 계획을 만들고 승인하면 사이트의 공지 페이지에 나옵니다. 메일은 보내지 않습니다(`mail` add-on이 이 버전에 없습니다). "남은 공지 초안 만들어줘"라고 하면 action draft가 일정에서 단계 전환 공지의 초안과 올릴 시각을 만들어 줍니다. 아래는 예제 일정으로 만든 실제 초안입니다.

```json
"drafts": [
  { "post_at": "2026-12-30T01:00:00.000Z", "title": "제출 마감 3일 전입니다", "body": "결과물 제출은 1월 2일 (토) 오전 10:00에 마감합니다." },
  { "post_at": "2026-12-31T00:00:00.000Z", "title": "maker-hack-2027 내일 시작", "body": "1월 1일 (금) 오전 09:00에 시작합니다." }
]
```

### 1.8 심사와 결과

0.4.0에서는 심사 설정을 검사하고 미리 계산하는 데까지 됩니다. "심사 기준 비중이랑 일정 보여줘"라고 하면 `event_get`이 기준별 실효 비중, 점수 식, 동점 규칙, 부문 규칙을 보여 줍니다. "점수 식을 이렇게 바꾸면 순위가 어떻게 돼?"라고 하면 `event_plan`에 팀별 원점수 표본(`sample`)을 넣어 새 설정과 지금 설정의 점수, 순위, 상을 나란히 계산합니다. 자세한 내용은 [판정 엔진](../../packages/mcp/README.md#판정-엔진)에 있습니다.

심사위원 링크와 점수 입력, 결과 미리보기·확정·공개 시각, 사이트의 결과 화면은 0.5.0부터 예정입니다(SPEC [17장](../SPEC.md#17-마일스톤과-릴리스)의 M4).

### 1.9 상태 점검과 현황판

"지금 상황 어때?"라고 하면 `status`가 팀, 조장, repo 권한, 잠금, 마감까지 남은 시간, 최근 계획을 요약합니다. "현황판 만들어줘"라고 하면 `status`(`html: true`)가 대회 폴더에 `status.html`을 씁니다. 스크립트도 외부 요청도 없는 파일 하나라 그대로 열거나 다른 운영진에게 보낼 수 있고 GitHub에서 아무것도 바꾸지 않습니다.

![현황판 위쪽: 요약 칸, 지금 할 일, 트랙별 마감](img/status-board.png)

점검 결과마다 무엇이 문제인지, 왜 중요한지, 어떻게 고치는지를 적고 어느 도구로 고치는지 알려 줍니다.

![현황판 가운데: 점검 결과와 팀 한눈에 보기](img/status-board-issues.png)

다른 점검은 `doctor`가 맡습니다. section 없이 부르면 org 설정(기본 repo 권한, 멤버의 repo 만들기, 2FA)과 App 권한을, section backend는 1.4의 백엔드를, section drift는 설정 원본과 시트·사이트에 반영된 revision이 맞는지를 봅니다. 반영본이 모두 같으면 이렇게 나옵니다.

```json
"sheet": { "revision": 1, "public_hash": "bdecb7fc472c330b" },
"site": { "revision": 1, "config_hash": "bdecb7fc472c330b" },
"in_sync": true,
"problems": []
```

### 1.10 대회가 끝나면

"보관하고 멘토 권한 회수"라고 하면 `repos_plan`(action freeze, archive)과 `repos_plan`(action reviewers, mode revoke_all)이 계획을 만듭니다. "개인정보 정리"라고 하면 `privacy_plan`이 운영진 PC의 기록에 남은 개인정보를 지웁니다. 공개 전환과 잠금 풀기에서 조심할 점은 [알아 둘 점](../../packages/mcp/README.md#알아-둘-점)에 있습니다.

## 2. 참가자: 대회 사이트

참가자는 대회 사이트 하나만 씁니다. 주소는 `event_init_plan`이 켠 GitHub Pages(`https://<org>.github.io/<저장소>/`)입니다. 페이지는 홈, 규칙, 공지, 신청, 내 신청 다섯 개이고 모두 대회 설정(`event.json`)에서 그립니다. 아래 화면은 저장소의 데모 모드로 찍었습니다. 데모 모드는 [공개 데모](https://forreal03.github.io/SimpleHackathon/)와 같고 Google 대신 "데모 계정으로 시작" 버튼이 나오며 신청 기록은 그 브라우저에만 남습니다. 실제 대회 사이트에는 그 자리에 Google 로그인 버튼이 나옵니다.

### 2.1 공개 화면

홈은 대회 이름, 일시와 장소, 지금 할 일 하나(모집 중이면 "참가 신청하기")를 크게 보여 주고 그 아래에 소개, 트랙과 부문, 일정, 상, 심사 기준, 자주 묻는 질문, 연락처를 둡니다.

![참가자 사이트 홈](img/site-home.png)

규칙 페이지에는 참가 규칙, 행동강령, 개인정보 고지(이용 목적, 수집 항목, 보유 기간, 동의 거부, 문의)가 있습니다. 개인정보 고지는 설정의 `privacy`에서 그리고 신청서의 동의 칸이 이 고지를 가리킵니다.

![규칙과 개인정보 고지](img/site-rules.png)

휴대전화 폭에서는 메뉴가 제목 아래로 내려오고 같은 내용을 한 줄로 보여 줍니다.

<img src="img/site-mobile-home.png" alt="휴대전화 폭의 홈" width="320">

### 2.2 Google 로그인으로 신청

"참가 신청하기"를 누르면 Google 계정으로 로그인합니다. 신청 내용을 그 계정에만 묶으려는 것이고 비밀번호나 계정은 키트가 따로 만들지 않습니다. 카카오톡 같은 앱 안의 브라우저에서는 Google 로그인이 막혀 있어서 다른 브라우저로 열어 달라는 안내가 나옵니다.

로그인하면 트랙을 고르고 설정의 질문에 답하고 동의 칸에 표시합니다. 사이트가 입력을 바로 검사해 보여 주고 백엔드가 같은 규칙으로 다시 검사합니다. 쓰던 내용은 그 기기에 임시로 저장됩니다.

![신청서](img/site-apply.png)

### 2.3 내 신청 확인, 수정, 취소

신청하면 내 신청(`/me/`)으로 넘어가 접수 상태와 낸 답을 보여 줍니다. 모집 마감 전에는 "마감 전 수정"으로 답을 고치고 "신청 취소"로 취소할 수 있습니다. 취소한 사람은 모집 기간 안에 다시 신청할 수 있습니다.

![내 신청](img/site-me.png)

운영진이 선발 상태를 바꾸면(1.6) 참가자는 같은 화면에서 합격, 대기, 불합격을 봅니다. 아래는 휴대전화 폭에서 합격으로 바뀐 내 신청입니다. 참가자가 신청을 고쳐도 선발 상태는 그대로입니다.

<img src="img/site-mobile-me.png" alt="휴대전화 폭의 내 신청, 합격" width="320">

### 2.4 결과 공개

일정에 결과 발표 시각이 있으면 홈의 일정에 나옵니다. 사이트에서 결과를 보여 주는 화면은 0.5.0부터 예정입니다(1.8).

## 3. 개발자 모드

비개발자 모드(guided, 기본)에서는 계획을 쉬운 말로 요약해 보여 줍니다. 개발자 모드(developer)는 같은 도구와 같은 승인 흐름을 쓰면서 계획에 JSON Patch, 편집 값, 파일 위치까지 보여 줍니다. 설정 파일을 git 저장소에 두고 직접 고치거나 리뷰하고 싶을 때 씁니다. 개발자 모드에서도 설정으로 끌 수 없는 규칙(locked invariants)은 그대로이고 외부 변경은 계획 → 승인 → 적용을 거칩니다.

### 3.1 작업 폴더를 git 저장소로 내보내기

"개발자 모드로 바꿔 줘, 설정은 ~/hackathon-ops-dev로 내보내 줘"라고 하면 `setup_wizard`(action mode, `export_to`)가 모드를 바꾸고 작업 폴더를 새 폴더로 복사합니다. 실제 결과의 일부입니다(경로는 줄였습니다).

```json
"mode": "developer",
"tracked": ["events/maker-hack-2027/event.yaml", "policies/app-policy.yaml"],
"ignored_by_git": 12,
"not_copied": ["secrets.env"],
"next": "Set HACKATHON_OPS_HOME to ~/hackathon-ops-dev in the MCP client config and restart the server; that folder is the source from then on. …"
```

내보낸 폴더의 `.gitignore`는 설정 원본(`profiles/`, `policies/`, `events/<id>/event.yaml`과 `assets/`)만 git이 추적하게 하고 `binding.json`, 반영본, `state.db`, 참가자 파일은 뺍니다. `secrets.env`는 복사하지 않습니다. 서버가 새 폴더를 원본으로 쓰게 하려면 결과의 `next`대로 MCP 클라이언트 설정의 `HACKATHON_OPS_HOME`을 바꾸고 서버를 다시 띄웁니다. 작업 폴더는 클라이언트가 서버를 띄울 때 넘기는 값이라 서버가 대신 바꾸지 않습니다. 옛 폴더는 그대로 남습니다.

### 3.2 설정 파일 직접 고치기

개발자 모드에서는 `event.yaml`을 편집기로 고치고 PR로 리뷰할 수 있습니다. 고친 뒤에는 CLI로 검사하고 대화에서 "설정 반영해줘"라고 하면 `event_plan`이 파일과 반영본의 차이를 JSON Patch로 보여 주는 계획을 만들고 승인한 뒤 `plan_apply`가 시트와 사이트에 같은 revision으로 씁니다. 설정 형식은 [`config/event.example.yaml`](../../config/event.example.yaml)과 [예제 두 개](../../examples/README.md), SPEC 6장에 있습니다.

### 3.3 CLI

`simple-hackathon` CLI는 0.4.0부터 npm 패키지 `simple-hackathon-ops-mcp`에 들어 있습니다. 따로 설치하는 패키지는 없고 MCP 서버와 같은 실행 파일입니다. 인자 없이 띄우면 MCP 서버이고 명령을 붙이면 CLI입니다. `npx -y simple-hackathon-ops-mcp@0.4.0 check <event.yaml>`처럼 부르고 패키지를 설치했다면 `simple-hackathon check <event.yaml>`로도 부릅니다. 저장소를 받아 빌드했다면 `node packages/mcp/dist/index.js`에 명령을 붙여 부릅니다.

```text
사용법:
  simple-hackathon check <event.yaml> [--home <dir>] [--json]
      설정을 검사합니다. 오류가 있으면 exit 1입니다. --json이면 진단을 JSON 하나로 찍습니다
  simple-hackathon build <event.yaml> --site <dir> [--revision <n>] [--home <dir>]
      검사한 뒤 사이트 폴더 <dir>에 event.json을 씁니다(revision 기본 0)
  simple-hackathon migrate <event.yaml> --from 0.1.0 --out <dir>
      MCP 0.1.0 설정을 <dir>/events/<id>/event.yaml(v2)로 옮깁니다
  simple-hackathon export --dev <dir> [--home <dir>]
      작업 폴더를 git 저장소로 쓸 <dir>에 내보냅니다(개발자 모드)
```

사내 해커톤 예제를 검사한 실제 출력입니다. 오류가 있으면 exit 1로 끝나므로 CI에서 그대로 쓸 수 있고 `--json`을 붙이면 진단과 개수를 JSON 하나로 받습니다.

```console
$ node packages/mcp/dist/index.js check examples/company-internal/events/corp-hack-2027/event.yaml
INFO  V3         scoring.criteria: 심사 총점의 만점(max_total)은 100점입니다.
검사 결과: 오류 0개, 경고 0개, 정보 1개
```

`build`는 사이트 폴더에 공개 설정 `event.json`만 씁니다. 비공개 설정(`_config`)은 쓰지 않으므로 그 폴더를 그대로 Pages에 올려도 됩니다. 계획 파일을 만드는 `plan`과 `_config.json`을 쓰는 `build --config`는 아직 없고 설정 반영은 대화의 `event_plan`으로 합니다(3.2).

대화 없이 작업 폴더를 내보낼 때는 `export --dev`를 씁니다.

```console
$ node packages/mcp/dist/index.js export --dev hackathon-ops-dev --home hackathon-ops
내보냈습니다: hackathon-ops-dev. git이 추적하는 설정 파일 2개, .gitignore로 뺀 파일 10개입니다.
복사하지 않은 것: secrets.env (비밀과 링크는 옮기지 않습니다)
MCP 설정의 HACKATHON_OPS_HOME을 이 폴더로 바꾸고 서버를 다시 띄우면 이 폴더가 원본이 됩니다.
```

## 이 안내의 화면과 출력

모든 이름, 주소, 계정은 가짜입니다(`example-hack-org`, `example.com`). 출력은 2026-12-06 main 빌드를 실제로 돌린 결과이고 길어서 일부만 옮겼으며 로컬 경로는 줄였습니다.

- 참가자 사이트: `npm run build -w packages/site`로 만든 데모 사이트를 로컬 정적 서버로 띄워 찍었습니다. 휴대전화 화면은 폭 390px입니다. 합격 화면은 데모의 신청 기록에서 상태만 바꿔 찍었습니다.
- 설정 마법사와 대화 출력: 빌드한 MCP 번들을 MCP SDK 클라이언트로 띄우고 `npm run smoke:e2e`가 쓰는 preload(`packages/mcp/test/e2e/preload.mjs`)로 외부 요청을 가짜로 돌렸습니다. Google 쪽은 저장소의 가짜 clasp와 가짜 웹 앱(Apps Script 하니스)이고 GitHub 쪽은 이 안내를 만들려고 따로 띄운 작은 가짜 API 서버입니다. 시트 메뉴의 연결 코드도 하니스에서 받았습니다.
- 현황판: `status`가 쓰는 같은 렌더러(`statusReport`, `renderStatusHtml`)를 소스에서 저장소의 가짜 GitHub(`packages/mcp/test/fake-gh.ts`)로 돌려 만든 `status.html`입니다. 점검 결과가 보이도록 일부 팀에 문제를 넣은 시험 데이터를 썼습니다.
