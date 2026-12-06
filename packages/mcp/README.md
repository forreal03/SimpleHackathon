# simple-hackathon-ops-mcp

[SimpleHackathon-ops](https://github.com/forreal03/SimpleHackathon)의 MCP 서버입니다.
해커톤을 GitHub에서 운영할 때 반복되는 일을 Claude 같은 MCP 클라이언트에게 말로 시킵니다.
참가 신청은 같은 저장소의 [참가자 사이트](../site)가 받고 이 서버는 그 결과(구글 시트 또는 로컬 CSV)를 읽어 GitHub org를 관리합니다.

- 명단의 팀 배정을 읽어 GitHub Team을 만들고 참가자를 초대·배정합니다. 조장은 팀 maintainer로 둡니다.
- 팀마다 트랙별 템플릿으로 private repo를 만들고 그 팀에만 쓰기 권한을 줍니다.
- 멘토·심사위원에게 담당 팀 repo만 읽기 전용으로 열어 주고 "모든 팀 보기"는 토글로 켜고 끕니다(private repo만).
- 참가자가 요청한 third-party GitHub App을 권한 기준으로 판정합니다. 요청은 GitHub 알림 메일로 받습니다.
- 마감 때 전체 또는 트랙별로 잠그고(권한을 저장해 두었다가 잠금 풀기로 그대로 복원) 제출 태그를 남깁니다.
- 서버 기준 push 기록으로 마감 이후 push, force push, 대회 전 작업을 짚어 줍니다.
- public 전환 전에 비밀 파일과 README를 점검합니다. 공개되면 모든 브랜치가 보이므로 비밀 파일 검사도 모든 브랜치에서 합니다(최대 50개).
- 대회가 끝나면 로컬에 남은 개인정보를 지웁니다.
- 판정 엔진으로 설정을 검사하고 점수·순위·상을 미리 계산합니다(0.3.0부터, 아래 "판정 엔진").
- 대회 시트와 거기 묶인 Apps Script 백엔드, 참가자 사이트 저장소를 만들고 설정을 시트와 사이트에 같은 revision으로 반영합니다. 신청자의 선발 상태와 공지도 계획으로 바꿉니다(0.4.0(아직 출판 전), 아래 "3. Google 백엔드와 참가자 로그인").

대회마다 바뀌는 값은 작업 폴더(`HACKATHON_OPS_HOME`)의 `events/<대회>/event.yaml` 하나에 있고 코드는 대회마다 고치지 않습니다.
처음 사용한 대회는 [ENDPoinT 2026](https://2026endpoint.github.io)입니다.

> English: an MCP server that runs a hackathon's GitHub org from a Google Sheet roster — teams, per-team repos from track templates, read-only reviewer access, third-party app review from GitHub's notification emails, submission freeze and pre-publication checks. Every change is a two-step plan → apply with a confirmation code.

## 안전장치

| 장치 | 내용 |
| --- | --- |
| Plan → Apply | GitHub을 바꾸는 툴은 먼저 변경 목록을 돌려주고 사람이 승인해야 실행됩니다. plan은 15분 뒤 만료되고 그사이 GitHub이나 시트가 바뀌면 실행을 거부합니다. |
| 서버가 직접 묻는 승인 | MCP 클라이언트가 elicitation을 지원하면 적용 단계에서 서버가 바뀔 내용을 담은 승인 창을 사람에게 직접 띄웁니다. 모델은 이 창에 답할 수 없고 계획 결과에 `confirm_code`도 싣지 않습니다. 지원하지 않는 클라이언트에서는 계획 결과에 `confirm_code`가 함께 오고 그 코드가 있어야 실행되지만 모델도 코드를 보므로 사람이 승인했는지 서버가 확인하지 못합니다. 그 사실을 결과의 `approval: "confirm_code_unverified"`와 감사 기록에 남깁니다. 적용 툴에는 클라이언트가 매번 사람에게 묻도록 `anthropic/requiresUserInteraction` 표시를 붙였지만 "항상 허용"이나 자동 승인 모드에서는 이 표시의 보장이 약해집니다. |
| 멱등·재개 | 이미 된 것은 건너뜁니다. 중간에 실패하면 같은 plan으로 다시 호출해 남은 것만 실행합니다. |
| 삭제 없음 | 팀·repo를 지우는 툴이 없습니다. 마감은 권한을 낮추고 보관(archive)합니다. |
| 시트는 정해진 요청으로만 | 0.3.0 방식의 명단 시트는 `spreadsheets.readonly`로 읽기만 합니다. 0.4.0(아직 출판 전)의 대회 시트에는 백엔드가 받는 운영자 서명 요청(설정 `_config`, 선발 상태, 팀·스태프 탭)으로만 쓰고 그 요청도 계획을 승인한 뒤에만 보냅니다. 툴 응답에는 이메일을 내보내지 않습니다. |
| 리뷰어는 읽기 전용 | 멘토·심사위원은 org 멤버가 아니라 repo 단위 outside collaborator, 권한은 `pull` 고정입니다(설정으로 못 올림). org owner로 올리는 기능은 일부러 없습니다. |
| 잠금은 되돌릴 수 있게 | 잠그기 직전 팀·개인·초대의 권한을 저장하고 잠금 풀기는 그 값으로만 복원합니다. |
| 메일은 데이터 | 앱 요청 메일에서는 정해진 형식의 필드만 뽑고 보낸 사람·링크 형식·org ID를 검증합니다. 본문을 지시로 따르지 않습니다. |
| 사람이 승인 | 앱 설치 승인은 API가 없어 항상 사람이 github.com에서 합니다. |
| 감사 로그 | 모든 apply와 결정은 `<HACKATHON_OPS_HOME>/events/<대회>/state.db`에 남습니다. |

## 준비

### 1. Node.js 22.13 이상

상태 저장에 Node 내장 `node:sqlite`를 씁니다(네이티브 빌드 없음). 설치는 npm 패키지로 바로 실행하거나 소스에서 빌드합니다.

0.2.0부터 npm 패키지는 파일 하나(`dist/index.js`)이고 런타임 의존성이 없습니다. 이 파일에는 서버와 서버가 쓰는 라이브러리(MCP SDK, zod, yaml)가 esbuild로 묶여 있습니다. 0.3.0부터 GitHub와 Google Sheets는 라이브러리 없이 Node 내장 `fetch`로 부릅니다. 그래서 `npx`는 이 패키지의 tarball 하나(약 0.3 MB)만 받고 다른 패키지를 설치하지 않습니다. 그 전 판인 0.1.0은 다른 방식입니다. tsc로 빌드한 여러 파일과 런타임 의존성 8개로 되어 있어 `npx`가 의존 패키지도 함께 설치합니다. 번들에 들어간 라이브러리 각각의 라이선스 전문은 `THIRD_PARTY_LICENSES`에, 이름·버전·라이선스 목록은 CycloneDX SBOM(`dist/sbom.cdx.json`)에 있습니다.

```bash
# npm 패키지로 (MCP 클라이언트 설정에 command: npx, args: [-y, simple-hackathon-ops-mcp@0.3.0])
npx -y simple-hackathon-ops-mcp@0.3.0

# 소스에서
git clone https://github.com/forreal03/SimpleHackathon.git && cd SimpleHackathon
npm install && npm run build      # packages/mcp/dist/index.js (번들 파일 하나)
```

**버전 고정**: MCP 클라이언트 설정에는 `simple-hackathon-ops-mcp@0.3.0`처럼 정확한 버전을 적기를 권합니다. 버전을 적지 않으면 npx가 실행할 때 최신 버전을 받아 오므로, 확인하지 않은 새 버전이 대회 중에 그대로 돌 수 있습니다. 새 버전으로 올릴 때는 릴리스 노트를 확인하고 숫자를 바꿉니다.
번들 안 라이브러리는 설치한 쪽의 `npm audit`에 보이지 않습니다. 그래서 이 저장소의 CI가 push마다, 그리고 매주 한 번 번들에 든 라이브러리의 보안 권고를 확인합니다(`scripts/audit-bundle.mjs`. GitHub는 60일 동안 활동이 없는 공개 저장소의 예약 실행을 멈춥니다). Dependabot은 `package.json`에 적은 직접 의존성의 새 버전을 올리고 번들 안의 간접 의존성에 대한 보안 수정 PR은 저장소 설정의 Dependabot security updates가 켜져 있을 때 올립니다. 권고가 나오면 다시 빌드해 새 버전을 냅니다. 0.2.0부터는 GitHub Actions의 trusted publishing으로 출판하므로 빌드 출처 증명(provenance)이 붙고 설치한 폴더에서 `npm audit signatures`로 확인할 수 있습니다(SPEC Q5).

**작업 폴더**: 대회 설정과 기록을 둘 폴더를 하나 정해 `HACKATHON_OPS_HOME`으로 지정합니다(예: `~/hackathon-ops`).
소스에서 쓸 때는 저장소의 `workspace/`(git 제외)를 쓰면 됩니다.

### 2. GitHub App

GitHub → Settings → Developer settings → GitHub Apps → New GitHub App

- Webhook: 끔
- 권한

  | 범위 | 권한 | 쓰는 곳 |
  | --- | --- | --- |
  | Organization → Members | Read and write | 팀 생성, 초대, 팀 배정 |
  | Organization → Administration | Read-only (org 설정 계획을 적용하려면 Read and write) | 설치된 앱 목록, org 설정 |
  | Repository → Administration | Read and write | repo 생성, 팀·협업자 권한, ruleset, 공개 전환, 보관 |
  | Repository → Contents | Read and write | 제출 태그, README·파일 목록·커밋 읽기 |
  | Repository → Metadata | Read-only | 기본 |
  | Repository → Pages | Read and write | 참가자 사이트 저장소의 GitHub Pages 켜기(0.4.0(아직 출판 전)) |

- Private key를 만들어 안전한 곳에 저장하고 App ID를 적어 둡니다.
- 대회 org에 설치합니다. 이 앱은 모든 repo를 관리해야 하므로 All repositories로 설치합니다. 이 앱 자신은 앱 정책 점검에서 빠집니다.

**어디에 만드나?** 비공개(private) GitHub App은 그 앱을 소유한 계정에만 설치할 수 있습니다. 그래서 둘 중 하나를 고릅니다.

- 대회 org 안에서 만듭니다(org Settings → Developer settings → GitHub Apps). 대회마다 새로 만들지만 범위가 가장 좁습니다.
- 개인 계정에 하나 만들고 public으로 둡니다. 여러 대회 org에 같은 앱을 설치할 수 있습니다. 다른 사람이 설치해도 private key 없이는 아무것도 할 수 없습니다.

MCP 서버 자체는 org에 등록하지 않습니다. 서버는 운영진 PC에서 돌고(아래 5번) org에는 이 GitHub App만 설치합니다.

시험해 볼 때는 GitHub App 대신 `GITHUB_TOKEN`(테스트 org의 owner 토큰)도 됩니다. GitHub CLI에 로그인돼 있다면 `HACKATHON_OPS_GITHUB_FROM_GH=1`로 `gh auth token`을 빌려 쓸 수 있어 설정 파일에 토큰을 적지 않아도 됩니다.

### 3. Google 백엔드와 참가자 로그인

0.4.0(아직 출판 전)부터 대회마다 Google 시트 하나와 거기 묶인 Apps Script 백엔드가 신청을 받습니다. 키트가 만들 수 있는 것은 키트가 하고 Google이 사람에게만 허락하는 단계는 `google_preflight`가 빈도, 이유, 바로가기와 함께 알려 줍니다. 어느 길로 갈지(Tier)도 이 도구가 고릅니다. PC에 Node 22.13 이상과 npx가 있으면 Tier 1, 없거나 Workspace 정책이 clasp를 막으면 Tier 0입니다.

사람이 하는 단계는 아래 표에 있습니다. 순서대로 하면 되고 `setup_status`와 `google_preflight`가 끝난 단계를 표시합니다.

| 단계 | 빈도 | 어디서 |
| --- | --- | --- |
| 참가자 로그인용 OAuth 클라이언트 ID 만들기. 동의 화면은 외부·"In production"으로 두고 웹 클라이언트의 승인된 JavaScript 원본에 사이트 주소를 넣습니다. 공개 값인 클라이언트 ID를 `setup_wizard`(action google, 인자 `event`)의 페이지에 붙여 넣으면 `event.yaml`의 `site.google_client_id`에 들어가고 다음 `event_plan`·`plan_apply`가 시트와 사이트에 반영합니다. | 조직당 1회 | [Google Cloud 콘솔](https://console.cloud.google.com/auth/clients) |
| (Tier 1) Google Apps Script API 켜기 | Google 계정당 1회 | [script.google.com/home/usersettings](https://script.google.com/home/usersettings) |
| (Tier 1) `npx -y @google/clasp@3.4.1 login`을 터미널에서 실행하고 브라우저에서 허용 | PC당 1회 | 터미널. 브라우저에는 Google 계정 하나만 로그인한 창을 씁니다. |
| (Tier 0) 키트 템플릿의 사본 만들기: `google_preflight`가 주는 템플릿 링크(`/copy`)를 대회 시트를 가질 Google 계정으로 열고 사본 만들기를 누르면 키트의 Apps Script도 함께 복사됩니다. 사본의 확장 프로그램 › Apps Script에서 배포 › 새 배포를 누르면 키트의 매니페스트가 웹 앱, 실행 계정 "나", 액세스 "모든 사용자"를 미리 골라 둡니다. 배포를 누르고 "액세스 승인"에서 허용한 뒤 `/exec`로 끝나는 웹 앱 주소를 복사합니다. | 백엔드당 1회 | 시트의 Apps Script 편집기 |
| 시트 메뉴 SimpleHackathon › 연결을 누르고 권한을 검토해 허용합니다. 대화상자에 나온 10분짜리 연결 코드를 `setup_wizard`(action google)의 페이지에 넣습니다. Tier 0이면 웹 앱 주소도 같이 넣습니다. | 백엔드당 1회, 권한이 늘면 다시 | 대회 시트 |
| 계획 승인 | 변경마다 | MCP 클라이언트의 승인 창 |

Tier 1에서는 "대회 열어줘"라고 하면 `event_init_plan`이 사이트 저장소(공개)와 Pages, 시트와 백엔드(clasp로 만들기, 코드 넣기, 버전, 웹 앱 배포), 첫 revision을 한 계획으로 묶습니다. 적용은 시트 메뉴 "연결"에서 멈추고 코드를 넣은 뒤 같은 계획을 다시 적용하면 남은 단계만 합니다. 백엔드만 만들 때는 `backend_plan`(action create)을 씁니다. 동의 화면은 "확인되지 않은 앱" 경고 문장과 함께 키트의 권한 세 개(설치된 시트, 외부 서비스, 시트 안 대화상자)를 보여 줍니다. 시트 메뉴에서 동의 창이 열리지 않으면 웹 앱 주소를 브라우저에서 열어 권한 검토를 눌러도 됩니다. Tier 0으로 만든 백엔드도 나중에 Node를 설치하면 `backend_plan`(action upgrade)으로 같은 주소를 유지한 채 올립니다.

키트를 올린 뒤에는 `backend_plan`(action upgrade)이 같은 배포를 새 버전으로 옮깁니다. 웹 앱 주소는 그대로이고 권한이 늘면 계획이 다시 승인하라고 미리 알립니다. 배포를 옮긴 뒤 약 2분 동안은 옛 버전과 새 버전이 번갈아 답하므로 `doctor`(section backend)가 잠시 뒤 다시 확인하라고 안내할 수 있습니다. 백엔드의 상태와 코드가 이 키트와 같은지는 `doctor`(section backend), 설정 원본과 시트·사이트의 revision이 맞는지는 `doctor`(section drift)가 봅니다.

### 4. 명단: 로컬 CSV 또는 구글 시트

0.3.0까지의 명단 방식입니다. 대회 시트(위 3번)에 묶인 대회는 시트의 `participants`·`teams` 탭에서 명단을 읽고 이 설정을 무시합니다. 0.4.0(아직 출판 전)은 `roster` 칸이 있으면 경고하고 0.5.0에서 없앱니다(CHANGELOG 0.4.0). 명단을 어디에 둘지는 대회마다 고릅니다. `setup_wizard`(action init)에서 정하거나, 나중에 `setup_wizard`(action roster_source)로 바꿉니다.

| 방식 | 언제 | 준비 |
| --- | --- | --- |
| `local` | 명단을 파일로 받았거나 클라우드 설정 없이 쓰고 싶을 때 | `setup_wizard`(action roster_source, source local)가 대회 폴더에 헤더가 들어간 `participants.csv`, `assignment.csv`를 만들어 줍니다. 채우기만 하면 됩니다. |
| `google_sheets` | [참가자 사이트](../site)가 쓰는 시트를 바로 읽을 때 | 아래 Google 인증 |

`event.yaml`의 `roster.spreadsheet`에 Drive나 브라우저에서 복사한 시트 링크를 그대로 넣습니다.
`doctor`(section roster)가 그 시트의 탭과 열을 읽어 설정과 무엇이 다른지와 누구에게 공유해야 하는지 알려 줍니다.

서버가 시트를 읽는 방법은 둘 중 하나입니다(둘 다 읽기 전용 `spreadsheets.readonly`).

- **서비스 계정(권장)**: Google Cloud 프로젝트에서 Google Sheets API를 켜고 서비스 계정 JSON 키를 받아 `GOOGLE_APPLICATION_CREDENTIALS`에 지정합니다. 시트를 그 서비스 계정 이메일(`doctor` section roster가 알려 줌)에 뷰어로 공유합니다.
- **내 구글 계정**: gcloud CLI로 한 번 로그인하면 공유 없이 내가 열 수 있는 시트를 읽습니다.

  ```bash
  gcloud auth application-default login \
    --scopes=https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/spreadsheets.readonly
  ```

로컬 CSV로 운영하면 Google 인증은 필요 없습니다(`roster.source: local`).

### 5. MCP 클라이언트에 등록

Claude Desktop (`claude_desktop_config.json`, Windows 예시):

```json
{
  "mcpServers": {
    "simple-hackathon-ops": {
      "command": "npx",
      "args": ["-y", "simple-hackathon-ops-mcp@0.3.0"],
      "env": {
        "HACKATHON_OPS_HOME": "C:\\Users\\me\\hackathon-ops",
        "GITHUB_APP_ID": "123456",
        "GITHUB_APP_PRIVATE_KEY_PATH": "C:\\keys\\hackathon-ops.private-key.pem",
        "GOOGLE_APPLICATION_CREDENTIALS": "C:\\keys\\service-account.json",
        "HACKATHON_OPS_OPERATOR": "운영진 이름"
      }
    }
  }
}
```

Claude Code:

```bash
claude mcp add simple-hackathon-ops --scope user \
  -e HACKATHON_OPS_HOME=$HOME/hackathon-ops \
  -e GITHUB_APP_ID=123456 \
  -e GITHUB_APP_PRIVATE_KEY_PATH=/path/to/key.pem \
  -e GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json \
  -- npx -y simple-hackathon-ops-mcp@0.3.0
```

`--scope user`면 어느 폴더에서 연 세션에서도 쓰입니다(`local`은 그 폴더에서만). 환경 변수 전체는 [config/.env.example](../../config/.env.example)에 있습니다.
두 예시 모두 버전을 고정해 두었습니다(위 "버전 고정"). 버전을 올릴 때는 이 숫자만 바꿉니다.

## 대회 설정

"새 대회 만들어줘: event_id `my-hack-2027`, org `MyHack2027`"라고 하면 `setup_wizard`가
[config/event.example.yaml](../../config/event.example.yaml)로 `<HACKATHON_OPS_HOME>/events/my-hack-2027/event.yaml`을 만듭니다. 0.3.0부터 이 양식은 v2 설정(`schema: 2`)이고 0.2.0까지는 0.1.0 형식이었습니다. 0.4.0(아직 출판 전)의 양식에는 명단 칸(`roster`)이 없고 명단은 `event_init_plan`이 만드는 대회 시트에서 받습니다(위 3번). 아래 표의 `roster` 항목은 0.3.0에서 만든 대회의 칸입니다.

0.3.0부터는 `setup_status`가 무엇이 비어 있는지 값 없이 알려 줍니다. GitHub App은 `setup_wizard`(action github, 인자 `org`)가 여는 내 PC의 페이지(`127.0.0.1`, 일회용 링크, 15분)에서 만들거나 연결합니다. App ID는 작업 폴더의 `config.json`에, 개인 키는 OS 키체인(macOS, Linux)이나 권한 0600 `secrets.env`에 저장되고 대화에는 나오지 않습니다. 환경 변수(`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_PATH`)가 있으면 그것이 먼저입니다. 모드는 `config.json`의 `mode`나 `HACKATHON_OPS_MODE`로 정하고 `setup_wizard`(action mode)로 바꿉니다. 비개발자 모드(guided, 기본)의 계획은 쉬운 말 요약을, 개발자 모드(developer)는 JSON Patch와 편집 값, 파일 위치까지 보여 줍니다.

핵심 항목:

| 항목 | 설명 |
| --- | --- |
| `github.org` | 대회용 org. 대회마다 새 org를 권합니다(새 org는 OAuth 앱 접근 제한이 기본으로 켜져 있음). |
| `github.team_name` | `Team{team_no}` → Team01. 트랙끼리 번호가 겹치면 `Team{team_no}{track_id}` → Team01H |
| `github.leader_team_role` | 조장의 팀 역할. 기본 `maintainer`(자기 팀에 org 멤버를 추가하고 팀 이름을 바꿀 수 있음), 또는 `member` |
| `roster.source` | `local`(CSV 파일) 또는 `google_sheets`. `setup_wizard`(action roster_source)로 바꿉니다. |
| `roster.*_tab`, `columns` | 시트 탭 이름과 열 이름 매핑. 열 이름이 다르면 여기만 고칩니다. |
| `tracks` | 트랙 ID, 템플릿 repo, 시트에 적히는 별칭(`해커톤`, `구현과제`), 트랙에 속한 팀 번호(`teams: ["01-10"]`), 트랙별 마감(`freeze_at`) |
| `repo` | 공개 범위, 팀·조장 권한, ruleset, topics, 공개 전 확인할 README 섹션 |
| `reviewers` | 멘토·심사위원 권한 만료 시각(사람은 `repos_plan`(action reviewer_set)으로 등록) |
| `schedule` | 시작 시각, 준비 기간(켜기/끄기 + 시작일), 마감(켜기/끄기 + 시각). 트랙마다 마감을 따로 켜고 끄거나 시각을 바꿀 수 있습니다. `event_plan`(action schedule)으로 바꾸면 이 파일에 저장됩니다. |

앱 정책은 모든 대회가 같이 쓰는 `<HACKATHON_OPS_HOME>/policies/app-policy.yaml`입니다(처음 `setup_wizard` 때 [config/app-policy.yaml](../../config/app-policy.yaml)에서 복사).

### 명단에 필요한 탭(파일)

- **참가자**: 신청서 응답. 이메일 열이 필수입니다. [참가자 사이트](../site)의 신청을 받는 범용 백엔드는 `participants` 탭에 이메일과 질문 응답을 기록합니다. 기존 명단 가져오기는 이메일 열이 있는 시트나 CSV를 읽습니다.
- **팀배정 탭**: 한 사람에 한 줄.

  ```csv
  팀 번호,이메일,역할,트랙
  01,leader@example.com,조장,해커톤
  01,member@example.com,,해커톤
  ```

- **GitHub 아이디**(선택): 신청서에서 GitHub 아이디를 받지 못했을 때만. 별도 구글 폼의 응답(이메일 자동 수집 + `GitHub 아이디`).

조장(역할이 `조장`/`leader`)은 팀 maintainer로 추가됩니다. 아직 org에 초대 중이면 일반 멤버로 들어온 뒤 다음 `teams_plan`에서 maintainer로 올라갑니다(초대에는 팀 역할을 담을 수 없습니다).

팀 README 템플릿은 [config/team-readme.template.md](../../config/team-readme.template.md)에 있습니다. 트랙 템플릿 repo에 넣어 두면 공개 전 점검이 빈 섹션을 알려 줍니다.

## 판정 엔진

0.3.0부터 들어 있는 기능입니다(npm의 0.2.0에는 없습니다). 이 도구들은 `events/<대회>/event.yaml`을 v2 설정(`schema: 2`, [`examples/reference-2track`](../../examples/reference-2track) 참고)으로 읽습니다. 프로필은 `<HACKATHON_OPS_HOME>/profiles/`에서, preset은 패키지 안에서 찾습니다. GitHub 도구도 v2 설정을 읽습니다. 이때는 `addons.github_ops`를 켭니다. 명단은 대회 시트에서 읽고 0.3.0의 MCP 전용 `roster` 섹션은 0.4.0(아직 출판 전)에서 경고와 함께 읽습니다. 0.1.0 형식의 `event.yaml`도 GitHub 도구는 그대로 읽고 `event_get`이 v2로 옮긴 결과를 보여 줍니다. 파일로 옮기려면 `simple-hackathon migrate <event.yaml> --from 0.1.0 --out <폴더>`를 씁니다. 이 CLI는 0.4.0(아직 출판 전)부터 이 패키지의 실행 파일에 들어 있어 서버를 띄우는 명령 뒤에 `migrate …`를 붙여 부릅니다(`simple-hackathon-ops-mcp migrate …`, 설치했다면 `simple-hackathon migrate …`). 명령 목록은 [사용 안내의 CLI](../../docs/usage/README.md#33-cli)에 있습니다.

| 툴 | 하는 일 |
| --- | --- |
| `event_get` | 설정을 검사하고 트랙·부문별 기준의 실효 비중과 만점, 점수 식, 동점 규칙, 부문 규칙, 일정, 켠 add-on을 보여 줍니다. 읽기 전용입니다. |
| `event_plan` | 설정 파일과 반영본의 차이(JSON Patch)로 계획을 만듭니다. `sample`에 팀, 심사위원별 원점수, 득표를 주면 새 설정으로 점수·순위·상을 계산하고 반영본 설정과 비교합니다. 아무것도 바꾸지 않습니다. |
| `decisions_plan` | 회의록이나 공문에서 뽑은 결정 패치(resource `hackathon://schema/decision-patch`)로 `event.yaml` 편집과 새 revision을 계획합니다. 결정마다 원문 인용이 문서에 그대로 있는지 확인하고 인용은 해시로만 남깁니다. 상금 합계와 예산, 높은 영향 결정(add-on 켜기, 심사위원·멘토 추가)을 따로 보여 줍니다. 명단(팀, 스태프) 결정은 0.3.0에서는 검사만 하고 0.4.0(아직 출판 전)부터 대회 시트의 `teams`·`staff` 탭에 씁니다. 문서를 읽는 절차는 prompt `import_decisions`가 안내합니다. |
| `plan_apply` | 모든 계획을 위 "안전장치"의 승인 흐름으로 적용합니다. `event_plan`의 계획은 대회 시트에 묶이지 않은 대회에서 대회 폴더의 `applied/_config.json`과 `applied/event.json`을 같은 revision으로 쓰고 묶인 대회(0.4.0(아직 출판 전))에서는 시트의 `_config`와 사이트의 `event.json`에 씁니다. |

`sample`의 팀과 심사위원은 이름이나 이메일이 아니라 id(영문자, 숫자, `_`, `-`)로 적습니다. 미채점 팀, 제출하지 않은 팀, 상 경계의 동점은 SPEC 7.4의 규칙대로 다루고 결과의 `blocking`과 `publishable`이 공개를 막는 이유를 알려 줍니다. 동점 순서, 수동 상, 빈 상은 `sample.decisions`로 정해 볼 수 있습니다.

## 도구 16개

0.4.0(아직 출판 전)의 도구입니다. npm의 0.3.0에는 14개가 있고 `google_preflight`, `event_init_plan`, `notice_plan`, `backend_plan`이 없습니다. 한 도구가 여러 일을 하면 `action`이나 `section`으로 고릅니다. 0.2.0 이름과의 대응은 아래 "0.2.0 도구 이름"에 있습니다.

| 툴 | 하는 일 | 바꾸는가 |
| --- | --- | --- |
| `setup_status` | 작업 폴더, 모드, GitHub 자격의 출처와 유효성, 대회 목록과 설정 오류 수, 대회마다 백엔드 바인딩과 운영자 키, 다음에 할 일. 값은 보여 주지 않습니다 | 아니오 |
| `setup_wizard` | action init(대회 폴더와 v2 `event.yaml` 만들기, 기본), github(GitHub App 마법사 링크), google(참가자 로그인 클라이언트 ID와 연결 코드를 넣는 페이지), mode(guided·developer), roster_source(명단 출처) | 작업 폴더만 |
| `doctor` | org 설정과 App 설치를 온라인으로 점검합니다. section roster는 명단 연결, backend는 백엔드 health와 코드 sha256·권한·운영자 키, drift는 설정 원본과 시트·사이트의 revision | 아니오 |
| `status` | 지금 상황 요약. section teams, github, audit. `html: true`면 `status.html` 현황판 | 아니오 |
| `event_get` | v2 설정 검사와 기준 비중, 점수 식, 부문, 일정, add-on. section schedule | 아니오 |
| `google_preflight` | 이 PC와 Google 계정에 맞는 Tier와 사람이 할 단계. clasp는 내려받지 않습니다 | 아니오 |
| `event_init_plan` | 대회 열기: 사이트 저장소와 Pages, 백엔드, 첫 revision. `from_event`로 지난 대회 설정을 복사 | 계획만 |
| `event_plan` | 설정 변경 계획과 점수 시뮬레이션(`sample`). 묶인 대회는 시트 `_config`와 사이트 `event.json`에 같은 revision으로 반영. action schedule은 마감·준비 기간 | 계획만 |
| `decisions_plan` | 회의록 결정 패치를 `event.yaml` 편집과 시트의 `teams`·`staff` 탭 쓰기로 계획 | 계획만 |
| `notice_plan` | 사이트 공지 올리기·고치기·내리기. action draft는 단계 전환 공지 초안과 올릴 시각 | 계획만 |
| `participants_plan` | 명단의 GitHub 아이디 점검. action status는 신청자의 선발 상태(접수, 합격, 대기, 불합격) | 계획만 |
| `teams_plan` | 팀 만들기와 초대. action roster_sync, move_member | 계획만 |
| `repos_plan` | 팀 repo 만들기. action org_settings, freeze, visibility, reviewers, reviewer_set, reviewer_remove | 계획만 |
| `backend_plan` | Apps Script 백엔드. action create(Tier 1은 clasp로 만들기, `tier: 0`은 사람 단계 안내), upgrade, addons, rollback | 계획만 |
| `privacy_plan` | 대회가 끝난 뒤 로컬 개인정보 정리 | 계획만 |
| `plan_apply` | 모든 계획을 승인 흐름으로 적용 | 예 |

add-on 도구 두 개는 작업 폴더의 어느 대회든 그 add-on을 켰을 때만 보입니다(0.4.0(아직 출판 전), 0.3.0에서는 늘 보임). 켜거나 끄면 서버가 `notifications/tools/list_changed`를 보내고 알림을 무시하는 클라이언트에서는 서버를 다시 띄웁니다.

| 툴 | add-on | 하는 일 | 바꾸는가 |
| --- | --- | --- | --- |
| `repo_activity` | `integrity_check` | 마감 이후 push, force push, 대회 전 작업 | 아니오 |
| `apps_review_plan` | `apps_review` | 앱 설치 요청. action list(기본), review, decide, drift, ingest | 계획만 |

## 대회 흐름

| 시점 | 말하기 예시 | 툴 |
| --- | --- | --- |
| 처음 (0.3.0부터) | "뭐가 아직 안 됐어?" | `setup_status` |
| 처음 (0.3.0부터) | "GitHub App 만들어줘(org는 my-hack-org)" | `setup_wizard`(action github) → 링크를 열어 App 만들기·설치 → `setup_status` |
| 처음 (0.3.0부터) | "계획에 JSON Patch까지 보여줘" | `setup_wizard`(action mode, developer) |
| 처음 (0.4.0부터 예정) | "구글 쪽 뭐 해야 해?" | `google_preflight` → 사람 단계(위 "3. Google 백엔드와 참가자 로그인") |
| 처음 (0.4.0부터 예정) | "대회 열어줘, 사이트 저장소는 my-hack-2027" | `event_init_plan` → `plan_apply` → 시트 메뉴 "연결" → `setup_wizard`(action google)에 코드 → 같은 계획 다시 `plan_apply` |
| 처음 (0.4.0부터 예정) | "참가자 로그인 클라이언트 ID 넣을게" | `setup_wizard`(action google) → `event_plan` → `plan_apply` |
| 준비 | "org 설정 점검해줘" | `doctor` |
| 언제나 (0.4.0부터 예정) | "백엔드 괜찮아?", "시트랑 사이트 설정 맞아?" | `doctor`(section backend, drift) |
| 모집 (0.4.0부터 예정) | "모집 시작 공지 올려줘", "남은 공지 초안 만들어줘" | `notice_plan`(action post, draft) → `plan_apply` |
| 모집 후 (0.4.0부터 예정) | "이 사람들 합격으로 바꿔줘" | `participants_plan`(action status) → `plan_apply` |
| 키트를 올린 뒤 (0.4.0부터 예정) | "백엔드 새 버전으로 올려줘" | `backend_plan`(action upgrade) → `plan_apply` → `doctor`(section backend) |
| 준비 | "멤버 repo 생성 꺼줘", "2FA 강제하면 누가 빠져?" | `repos_plan`(action org_settings) → `plan_apply` |
| 준비 | "명단은 로컬 CSV로 할게" / "명단은 이 시트로: <링크>" | `setup_wizard`(action roster_source) |
| 준비 | "시트 연결 확인해줘" | `doctor`(section roster) |
| 준비 | "명단 확인해줘" | `teams_plan`(action roster_sync, 문제가 0이 될 때까지), `participants_plan` |
| 대회 전 | "팀 만들고 초대해줘" | `teams_plan` → 확인 → `plan_apply` |
| 대회 전 | "팀별 repo 만들어줘" | `repos_plan` → `plan_apply` |
| 대회 전 | "@mentor를 3팀 멘토로 등록해줘" | `repos_plan`(action reviewer_set, 담당 팀) → `repos_plan`(action reviewers, mode sync) → `plan_apply`, 사람별 repo 링크 반환 |
| 언제나 | "멘토가 다른 팀도 보게 해줘", "심사위원이 repo 봐야 해" | `repos_plan`(action reviewer_set, scope all) → `repos_plan`(action reviewers, mode sync) (private repo에만 읽기 권한) |
| 대회 중 | "앱 요청 확인해줘" | 메일 검색 → `apps_review_plan`(action ingest) → `apps_review_plan`(action decide) → 메일 링크로 승인 |
| 대회 중 | "앱 상태 점검" | `apps_review_plan`(action list, drift) |
| 마감 | "전체 잠가줘" / "해커톤 트랙만 잠가줘" | `repos_plan`(action freeze) / `repos_plan`(action freeze, track) → 확인 → `plan_apply` |
| 마감 | "마감 이후 push 있었는지 봐줘" | `repo_activity` |
| 언제나 | "준비 기간 11/4부터 허용해줘", "해커톤 트랙 마감 11/14 11시로 미뤄줘", "구현과제는 마감 판정 꺼줘" | `event_plan`(action schedule) (확인은 `event_get`(section schedule)) |
| 마감 | "공개로 바꿔줘" | `repos_plan`(action visibility, public) → `plan_apply` |
| 심사 후 | "보관하고 멘토 권한 회수" | `repos_plan`(action freeze, archive), `repos_plan`(action reviewers, mode revoke_all) |
| 필요하면 | "잠금 풀어줘" | `repos_plan`(action freeze, unfreeze) — 저장해 둔 권한 그대로 복원 |
| 종료 | "개인정보 정리" | `privacy_plan` → `plan_apply` |
| 언제나 | "기록 보여줘" | `status`(section audit, teams), `repo_activity` |
| 언제나 | "지금 상황 어때?", "조장 다 올라갔어?", "현황판 만들어줘" | `status` (읽기 전용, 명단 없이 동작). `html: true`면 대회 폴더에 `status.html` 현황판을 만듭니다 |
| 준비 (0.3.0부터) | "심사 기준 비중이랑 일정 보여줘" | `event_get` (v2 설정) |
| 준비·심사 전 (0.3.0부터) | "점수 식을 이렇게 바꾸면 순위가 어떻게 돼? 지난번 점수표로 계산해 봐" | `event.yaml` 수정 → `event_plan(sample)` → 확인 → `plan_apply` |
| 회의 뒤 (0.3.0부터) | "이 회의록 결정 반영해줘: notes/3월2일.md" | prompt `import_decisions` → `decisions_plan` → 확인 → `plan_apply` |

### 앱 설치 요청 처리

GitHub에는 org에 들어온 앱 설치 요청을 읽는 API가 없습니다. 대신 owner에게 이런 메일이 옵니다.

```text
제목:  Request to install Vercel in MyHack2027
본문:  @someone has requested the installation of Vercel at your organization MyHack2027.
       https://github.com/apps/vercel/installations/new/permissions?request_id=…&target_id=…
```

Gmail 커넥터가 연결된 클라이언트에서 "앱 요청 확인해줘"라고 하면 Claude가
`from:noreply@github.com subject:"Request to install"` 메일을 찾아 원문을 `apps_review_plan`(action ingest)에 넘깁니다.
메일함 전체를 읽는 권한을 서버에 주지 않으려고 서버에는 메일 권한을 두지 않았습니다.

판정 기준(가장 위험한 권한 하나로 결정):

| 단계 | 조건 | 승인 |
| --- | --- | --- |
| reject | org 범위 write, repo `secrets: write`, All repositories 설치, `deny` 목록 | 승인 불가 |
| review2 | repo `administration`·`workflows` write, 개인 계정 소유 앱 | 운영진 2명 |
| review1 | 그 밖의 repo write | 운영진 1명 |
| allow | read만 | 확인 후 승인 |

`allow` 목록의 앱은 한 단계 낮게 봅니다(reject는 그대로). 승인할 때는 항상 "Only select repositories"에서 요청한 팀 repo만 고릅니다.

## 0.2.0 도구 이름

0.3.0부터 도구는 14개입니다(SPEC 12.4). 0.2.0의 도구 33개를 일의 종류대로 묶었고 한 도구가 여러 일을 하면 `action`(계획·설정)이나 `section`(읽기)으로 고릅니다. 빼면 기본 일을 합니다. 계획과 적용이 한 도구였던 `repos_freeze`, `team_move_member`, `event_close`, `schedule_set`도 이제 계획만 만들고 적용은 모두 `plan_apply`가 합니다. 옛 이름의 도구는 남기지 않으므로 0.2.0 이름으로 부르면 "도구 없음" 오류가 납니다. 서버 instructions에도 같은 표가 있어 모델이 새 이름을 고릅니다.

| 0.2.0 | 0.3.0 |
| --- | --- |
| `event_init` | `setup_wizard`(action init, 기본) |
| `roster_source_set` | `setup_wizard`(action roster_source) |
| `org_check` | `doctor` |
| `roster_sources` | `doctor`(section roster) |
| `status_report` | `status` |
| `teams_list` | `status`(section teams) |
| `reviewers_list` | `status`(section github) |
| `audit_query` | `status`(section audit) |
| `schedule_get` | `event_get`(section schedule) |
| `schedule_set` | `event_plan`(action schedule) |
| `github_handles_check` | `participants_plan` |
| `roster_sync` | `teams_plan`(action roster_sync) |
| `team_move_member` | `teams_plan`(action move_member) |
| `org_settings_plan` | `repos_plan`(action org_settings) |
| `repos_freeze` | `repos_plan`(action freeze) |
| `repos_visibility_plan` | `repos_plan`(action visibility) |
| `reviewers_plan` | `repos_plan`(action reviewers). 그 도구의 `action`(sync, revoke_all)은 `mode`가 됩니다 |
| `reviewer_set`, `reviewer_remove` | `repos_plan`(action reviewer_set, reviewer_remove) |
| `repos_activity` | `repo_activity` |
| `apps_list`, `app_review`, `app_decide`, `apps_drift`, `app_requests_ingest` | `apps_review_plan`(action list(기본), review, decide, drift, ingest) |
| `event_close` | `privacy_plan` |
| `org_settings_apply`, `teams_apply`, `repos_apply`, `repos_visibility_apply`, `reviewers_apply`, 두 단계 도구에 `plan_id`를 주던 두 번째 호출 | `plan_apply` |

## 알아 둘 점

- **2FA 강제**: GitHub API로는 켜고 끌 수 없어 사람이 설정 화면에서 바꿉니다. 켜는 순간 2FA가 없는 멤버와 협업자는 org에서 빠집니다. `repos_plan`(action org_settings)에 `require_two_factor: true`를 주면 빠질 사람 목록과 설정 링크를 보여 줍니다. 참가자를 초대하기 전에 정하세요.
- **Rulesets**: 무료 org의 private repo에는 ruleset을 걸 수 없습니다. 이 경우 자동으로 건너뛰고 경고만 남깁니다.
- **잠금의 한계**: org owner는 GitHub 규칙상 모든 repo에 admin이라 잠가도 push할 수 있고 설치된 앱도 push할 수 있습니다. 제출 태그가 마감 시점의 코드를 표시합니다. 완전히 막으려면 보관(archive)합니다.
- **잠금 대상 찾기**: 잠금·공개·활동 점검·멘토 권한은 명단 없이 `repo.name_pattern`(예: `team{team_no}`)으로 GitHub에서 팀 repo를 찾고 트랙은 `tracks.<트랙>.teams` 범위로 정합니다.
- **준비 기간과 마감 토글**: 준비 기간을 켜면 `prep_from`부터 시작 전까지의 커밋은 정상으로 보고 그보다 이른 커밋만 짚습니다(시작일 없이 켜면 시작 전 커밋 전부 허용). 마감을 끄면 그 트랙은 마감 이후 push를 판정하지 않지만 잠금은 그대로 할 수 있습니다. 마감 전에 잠그면 경고가 나옵니다. 마감이 꺼져 있거나 없는 트랙은 마감이 지났는지 알 수 없어 public 전환을 막고 그런 트랙이 하나라도 있으면 다른 트랙의 public 전환도 막습니다. 그래도 공개하려면 `allow_while_running`을 줍니다. 마감을 끄거나 지우거나 앞당기는 `event_plan`(action schedule)은 바로 쓰지 않고 계획을 돌려주며 사람이 승인한 뒤 `plan_apply`로 적용해야 저장됩니다. 늦은 push 판정과 public 전환 시점이 바뀌는 변경이기 때문입니다.
- **커밋 시각과 push 시각**: 커밋 시각은 커밋한 사람이 정할 수 있어 위조가 가능하지만 `repo_activity`의 push 기록은 GitHub 서버 시각입니다. 둘 다 판정이 아니라 심사위원이 볼 곳을 짚어 주는 참고 자료입니다.
- **멘토·심사위원과 public repo**: public repo는 누구나 읽을 수 있어 권한을 추가하지 않고 이미 준 권한도 그대로 둡니다.
- **public 전환**: 공개된 동안 누가 clone·fork한 것은 다시 private으로 바꿔도 회수되지 않습니다. 참가자에게 미리 알리세요.

## 개발

```bash
# packages/mcp 에서
npm test          # vitest(src 대상), GitHub은 메모리 fake로 대체
npm run typecheck
npm run build     # 번들 dist/index.js, config/·LICENSE 복사, THIRD_PARTY_LICENSES와 dist/sbom.cdx.json 생성
npm run smoke     # 빌드된 서버를 stdio로 띄워 툴 목록과 오프라인 툴 확인. 같은 확인을 node_modules가 없는
                  # 임시 폴더의 패키지 복사본으로 한 번 더 하고, 출판물(의존성 0, 번들 크기, 파일 목록, 라이선스)을 검사
npm run smoke:e2e # 빌드된 번들을 SDK 클라이언트(stdio)로 띄우는 end-to-end 시험(test/e2e): 도구 16개와 입력 스키마,
                  # setup_status, setup_wizard 페이지(시계를 앞당기고 GitHub은 가짜 서버), 승인 세 경로, import_decisions,
                  # 두 모드, npm pack tarball을 빈 폴더에 설치해 npx로 띄우기. 먼저 build가 필요합니다
node scripts/bundle.mjs --compare   # minify 방식별 번들 크기(raw, gzip) 비교
```

구조:

```
src/
  config/     event.yaml · app-policy.yaml 스키마와 로딩
  roster/     시트/CSV 읽기, 명단 결합과 문제 점검
  github/     GhApi 인터페이스와 fetch 구현
  plans/      plan → apply 엔진과 팀·repo·마감·공개·리뷰어·종료 plan
  event/      v2 설정과 판정 엔진(core)을 쓰는 event_get, event_plan(plan_apply로 적용)
  apps/       앱 정책 판정, 설치 요청 메일 파싱
  ops/        읽기 전용 툴과 앱 툴
  state/      대회별 SQLite (plan, 감사 로그, 앱 결정, 요청)
  tools/      영역별 작업 정의(설정, 현황, 대회 설정, GitHub, 앱)
  server.ts   instructions, 작업을 도구 16개로 묶는 표, add-on 도구 등록, 승인 묻기(input_required)
scripts/
  bundle.mjs         src/index.ts → dist/index.js (esbuild, Node 내장 모듈만 밖에 두는 ESM 파일 하나)
  third-party.mjs    번들의 metafile(build/metafile.json) → THIRD_PARTY_LICENSES, dist/sbom.cdx.json
  check-package.mjs  출판물 검사: dependencies 없음, 번들 1.6 MB 이하, npm pack 파일 목록과 bin, 라이선스 누락과 전문, README의 고정 버전
  smoke.mjs          실제 MCP 클라이언트로 서버 확인(저장소 안, 그리고 격리된 복사본)
  call.mjs           툴 하나를 불러 결과 출력
```

판정 엔진은 `packages/core`의 소스를 그대로 가져다 씁니다. `tsconfig.json`의 `paths`와 `vitest.config.ts`의 alias가 `@simple-hackathon/core`를 core 소스로 연결하고 esbuild가 번들에 함께 넣습니다. core의 preset 파일은 빌드할 때 `dist/presets/`로 복사됩니다.

`dist/`, `config/`, `LICENSE`, `THIRD_PARTY_LICENSES`, `build/`는 빌드 결과라 git에 넣지 않습니다.
라이브러리는 모두 `devDependencies`에 있습니다. 빌드할 때 번들 안으로 들어가므로, 패키지를 설치하는 쪽에는 필요 없습니다.

## License

MIT. 번들에 들어간 라이브러리의 라이선스는 `THIRD_PARTY_LICENSES`에 있습니다.
