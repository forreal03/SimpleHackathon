# examples

설정 상속(preset → profile → event)을 보여 주는 예제 두 개입니다. 이름, 메일, 시트 주소는 모두 가짜입니다.

| 예제 | 구조 |
| --- | --- |
| [`reference-2track`](reference-2track) | reference case(ENDPoinT 2026)와 같은 구조. `preset:standard-2track` + `preset:university-students` → `profiles/example-univ.yaml` → `events/example-2027/event.yaml`. 두 트랙, 인기투표, 점수식 `0.85 * judge + if(avg_votes > 0, 15 * sqrt(min(1, votes / (2 * avg_votes))), 0)` |
| [`company-internal`](company-internal) | 사내 해커톤. `preset:single-track` + `preset:company-internal` → `profiles/example-corp.yaml` → `events/corp-hack-2027/event.yaml`. 트랙 하나, 부문 둘(학생 인턴 / 정직원, 자동 판정, 첫 최종 제출 때 고정), GitHub·인기투표 없이 가중합 기본 점수 |

저장소 루트에서 빌드한 뒤 검사하고 `event.json`을 만듭니다.

```bash
npm run build
node packages/core/dist/cli.js check examples/reference-2track/events/example-2027/event.yaml
node packages/core/dist/cli.js build examples/reference-2track/events/example-2027/event.yaml --site /tmp/site
```

`reference-2track`은 reference case를 그대로 재현하려고 인기투표(`popular_vote`)를 켜 둡니다. 인기투표 add-on은 키트 0.4.0에 아직 들어 있지 않아서 이 설정을 그대로 시트와 사이트로 배포하면 `backend_plan`과 배포 계획이 거절합니다(D99). 로컬 `check`와 `build`는 그대로 통과하고 MCP의 `event_plan`은 경고만 합니다. 0.4.0으로 실제 대회를 열려면 대회 설정에서 두 곳을 고칩니다. `addons.popular_vote`를 `{ enabled: false }`로 바꾸고 `scoring.formula`에서 투표를 쓰는 항(`votes`, `avg_votes`)을 빼서 예를 들어 `formula: "judge"`로 둡니다. MCP에서는 `event_plan`으로 이렇게 고쳐 달라고 하면 승인을 받아 씁니다.

`reference-2track`의 `roster` 칸(0.3.0의 명단 시트 위치)도 같은 이유로 남겨 둡니다. 0.4.0의 `check`는 이 칸에 경고(`ROSTER_DEPRECATED`)를 하나 냅니다. 대회 시트(백엔드)에 묶인 대회는 명단을 시트의 `participants`·`teams` 탭에서 읽고 이 칸을 무시합니다. 이 칸은 0.5.0에서 없어집니다. 0.3.0 명단 시트의 탭과 열 이름까지 적어 두었으므로 백엔드에 묶지 않은 채로도 MCP의 GitHub 도구(`status` 등)가 이 예제를 읽습니다. 시트 ID는 가짜입니다.

`company-internal`이 켠 수상작 화면(`award_show`)도 키트 0.4.0에 아직 없어서 이 설정으로는 `backend_plan`이 백엔드를 만들지 않습니다. 백엔드를 만들려면 `addons.award_show`를 `{ enabled: false }`로 바꿉니다. 이 예제는 `github_ops`를 켜지 않으므로 MCP의 GitHub 도구는 이 대회를 다루지 않습니다. `event_get`의 `schedule`은 저장소 마감 없이 대회 일정만 보여 줍니다.

`profile:<이름>`은 이벤트 파일이 `<home>/events/<id>/event.yaml`에 있으면 `<home>/profiles/<이름>.yaml`에서 찾습니다. 다른 곳에 두었다면 `--home <home>`을 줍니다. 두 예제의 `event.json`은 [`packages/core/test/__snapshots__`](../packages/core/test/__snapshots__)에 있습니다.
