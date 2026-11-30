# CHANGELOG

npm 패키지 [`simple-hackathon-ops-mcp`](https://www.npmjs.com/package/simple-hackathon-ops-mcp)의 버전별 변경 기록입니다. 버전마다 "설정 영향"을 적습니다(SPEC 18.4의 7번, REL-3). 값은 셋 가운데 하나입니다.

- **없음**: 기존 설정을 그대로 씁니다.
- **자동 변환**: 키트가 기존 설정을 새 형식으로 바꿔 줍니다.
- **수동 조치**: 운영진이 설정을 직접 고쳐야 합니다. 무엇을 고칠지 그 절에 적습니다.

## 0.2.0 (2026-12-01)

설정 영향: 없음

- npm 패키지가 런타임 의존성이 없는 파일 하나(`dist/index.js`)가 됩니다(M1, D1). `npx`가 처음 받는 양이 패키지 145개(7.30 MiB)에서 tarball 하나(약 417 KB)로 줄고 풀어 놓은 크기는 55.3 MiB에서 1.6 MB로 줄어듭니다.
- 번들에 들어간 라이브러리의 라이선스 전문(`THIRD_PARTY_LICENSES`)과 CycloneDX SBOM(`dist/sbom.cdx.json`)을 함께 냅니다.
- source map(`.js.map`, 0.1.0에는 29개)을 싣지 않습니다. 오류의 stack trace는 `dist/index.js`의 압축된 위치를 가리키고 함수 이름은 남습니다(SPEC 13.3).
- 도구가 33개가 됩니다. 0.1.0의 도구 32개는 이름과 인자가 그대로이고 바뀐 동작은 아래에 적었습니다.
- 읽기 전용 현황 도구 `status_report`를 더합니다. 명단 없이 GitHub만 읽어 팀별 구성원과 조장의 repo 권한, 잠금 상태, 앱, 멘토·심사위원, 최근 계획과 할 일을 한 번에 보여 주고 `html: true`면 대회 폴더에 `status.html`을 씁니다.
- `repos_visibility_plan`이 public 전환 전에 기본 브랜치만이 아니라 모든 브랜치(최대 50개)에서 비밀 파일을 찾습니다. 브랜치가 50개를 넘거나 파일 목록이 잘리면 경고합니다.
- `teams_plan`과 `repos_plan`이 GitHub 아이디 없이 이메일만 낸 조장을 경고합니다. 0.1.0은 이런 조장에게 maintainer 역할과 repo 권한을 주지 않으면서 알리지 않았습니다.
- 적용에는 사람의 승인이 필요합니다(SPEC 12.2). 0.1.0은 계획 결과에 확인 코드를 실어 보내 모델이 사람에게 묻지 않고 적용 툴을 부를 수 있었습니다. 이제 클라이언트가 MCP elicitation을 지원하면 계획 결과에 `confirm_code`를 싣지 않고 적용 단계에서 서버가 승인 창을 사람에게 직접 띄웁니다. 거절하거나 창을 닫으면 아무것도 바꾸지 않습니다. 지원하지 않는 클라이언트는 0.1.0처럼 확인 코드로 적용하고 결과에 `approval: "confirm_code_unverified"`가, 감사 기록에 `<계획 종류>:approve` 행이 남습니다.
- 확인 코드로 적용할 때 한 계획에 틀린 코드가 5번 들어오면 그 계획은 무효가 되고 감사 기록에 `invalidated`가 남습니다(SPEC 12.2). 0.1.0은 시도 횟수에 제한이 없었습니다. 계획을 새로 만들면 다시 적용할 수 있습니다.
- 0.1.0 사용자 안내: 도구 이름은 그대로입니다. `*_apply` 툴의 `confirm_code`는 필수에서 선택으로 바뀌었고(elicitation을 지원하는 클라이언트에서는 주지 않음), `repos_freeze`·`team_move_member`·`event_close`는 `plan_id`만으로도 적용 단계를 부를 수 있습니다. 적용할 수 있는 툴에는 `_meta`의 `anthropic/requiresUserInteraction` 표시가 붙습니다.
- `schedule_set`이 마감을 끄거나 지우거나 앞당기면 바로 쓰지 않고 계획(`plan_id`)을 돌려줍니다. 사람이 승인한 뒤 `plan_id`(elicitation이 없으면 `confirm_code`도)로 다시 불러야 `event.yaml`에 저장됩니다. 새 선택 인자 `plan_id`, `confirm_code`가 생겼고 마감을 미루거나 새로 정하는 변경, 준비 기간과 시작 시각은 0.1.0처럼 바로 씁니다.
- `repos_visibility_plan`이 마감을 알 수 없는 트랙을 마감 전으로 봅니다(SPEC GH-6). 0.1.0은 마감 판정이 꺼져 있거나 `freeze_at`이 없는 트랙의 repo를 언제든 public으로 바꾸고 다른 트랙이 아직 진행 중인지도 보지 않았습니다. 이제 그런 repo는 private으로 남기고, 그런 트랙이 하나라도 있으면 다른 트랙의 public 전환도 거절합니다. 마감 판정을 끈 트랙이 있는 대회는 공개할 때 `allow_while_running: true`를 주거나 `schedule_set`으로 마감을 다시 정해야 합니다. `event.yaml`을 고칠 필요는 없습니다.
- `repos_freeze`가 설치된 GitHub App 목록을 읽지 못하면(권한 부족, 네트워크 오류, rate limit) 계획 경고에 "Could not check installed apps"와 그 이유를 남깁니다. 0.1.0은 이 실패를 조용히 넘겨 잠근 뒤에도 쓸 수 있는 앱이 없는 것처럼 보였습니다. `archive: true`면 모든 앱이 막히므로 확인하지 않습니다.
- `app_requests_ingest`가 날짜(`date`)를 읽을 수 없는 메일을 `rejected`에 이유와 함께 넣고 건너뜁니다. 0.1.0은 그런 메일이 하나라도 있으면 호출 전체가 오류로 끝났습니다.
- 바깥에서 들어온 글이 도구 결과에 실릴 때 제어 문자와 양방향 문자를 지우고 길이를 줄입니다(SPEC 12.3, MCP-8). 0.1.0은 브랜치 이름, 파일 경로, 팀 이름에만 이렇게 했습니다. 이제 공개 신청 폼에서 온 참가자 이름(40자)과 팀 번호·트랙 값, 가린 이메일, 거절한 메일 제목, 앱 설치 요청의 앱 이름, GitHub App 이름, 시트의 제목·탭·열 이름도 같은 처리를 거칩니다. 이름이 40자를 넘으면 결과에서 잘려 보입니다.
- 서버가 알리는 버전을 `package.json`에서 읽습니다. 0.1.0까지는 코드에 적힌 숫자였습니다.
- 저장소 이름이 `SimpleHackathon`으로 바뀌어 패키지의 저장소·이슈 링크가 새 주소를 가리킵니다.

## 0.1.0 (2026-11-09)

설정 영향: 없음(첫 판)

- 처음 공개한 판입니다. 대회용 GitHub org를 운영하는 MCP 서버이고 도구는 32개입니다.
