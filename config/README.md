# config

대회마다 복사해서 쓰는 설정 양식입니다. 실제 값(시트 주소, 키, 참가자 명단)은 여기에 넣지 말고 작업 폴더(`HACKATHON_OPS_HOME`, 저장소 안에서는 git에서 빠지는 `workspace/`)에 둡니다.

| 파일 | 쓰는 곳 | 내용 |
| --- | --- | --- |
| [`event.example.yaml`](event.example.yaml) | MCP | 대회 설정 양식(v2, `schema: 2`). `setup_wizard`(0.2.0의 `event_init`)가 대회 id, 이름, org를 채워 `<HOME>/events/<대회>/event.yaml`로 씁니다. preset, 일정, 트랙의 팀 번호, 개인정보 고지, `github_ops`, 팀·repo 이름 규칙. 명단 칸은 없고 명단은 `event_init_plan`이 만드는 대회 시트에서 받습니다(0.4.0부터). 0.2.0까지의 형식은 `simple-hackathon migrate`로 옮깁니다 |
| [`app-policy.yaml`](app-policy.yaml) | MCP | third-party GitHub App 판정 기준. 모든 대회가 같이 씁니다(`<HOME>/policies/`로 복사) |
| [`team-readme.template.md`](team-readme.template.md) | 팀 repo | 트랙 템플릿 repo에 넣을 README. public 전환 전에 빈 섹션을 확인합니다 |
| [`.env.example`](.env.example) | MCP | 환경 변수 목록(GitHub App, Google 인증, 작업 폴더) |

참가자 화면은 대회 설정에서 공개 값만 추린 `event.json`을 읽습니다. 질문은 `intake`에, 모집 기간은 `schedule.recruit`에 적습니다.
