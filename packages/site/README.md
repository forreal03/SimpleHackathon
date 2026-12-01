# 참가자 사이트

대회 안내, 규칙과 개인정보 고지, 공지, 신청서와 내 신청을 보여 줍니다. [공개 데모](https://forreal03.github.io/SimpleHackathon/)에서 예제 대회를 볼 수 있습니다. 데모 계정과 신청 기록은 이 브라우저에서만 사용합니다.

## 로컬 데모

```sh
npm run build -w packages/site
python3 -m http.server 8000 --directory packages/site/dist
```

브라우저에서 `http://localhost:8000`을 엽니다. 내 신청 화면에서 신청을 수정하거나 취소할 수 있습니다.

## 대회 설정과 배포 파일

- `event.yaml`의 `intake.fields`와 `intake.consents`에 질문과 동의를 적습니다. `schedule.recruit`에서 모집 기간을 정합니다.
- 대회 안내는 `site`에서, 수집 항목과 보유 기간은 `privacy`에서 가져옵니다. 주최 측 정책 주소가 있으면 `site.policy_links`에 적습니다. `site.theme.font: system`이면 웹 글꼴을 요청하지 않습니다.
- 사이트 루트의 `event.json`은 core가 만든 공개 설정입니다. 공지는 `notices.json`에 `title`, `body`, 선택 항목 `at`을 가진 객체 목록으로 둡니다.
- `dist/site`는 MCP 출판물에 들어갑니다. 게시 단계에서 `shell.mjs`의 `createShells`에 공개 설정, 두 언어 표, 사이트 주소와 Apps Script 웹 앱 주소를 넘깁니다. 생성한 HTML을 사이트 루트에 쓰고 브라우저 자산은 `kit/<버전>/`에 둡니다.
- 실제 신청을 받을 때는 `site.google_client_id`를 설정하고 같은 대회 설정을 [범용 백엔드](../backend)에 반영합니다.
