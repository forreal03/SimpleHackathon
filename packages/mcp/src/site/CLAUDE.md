# packages/mcp/src/site

참가자 사이트 저장소와 시트의 `_config`에 반영본을 쓰는 곳입니다(SPEC 5.3, CFG-6, SITE-4, SITE-15, M3 J). 예산 영역은 "계획·반영본"입니다(`test/budget.test.ts`).

## 파일

- `publish.ts`: 바인딩(`binding.json`의 웹 앱 주소와 `site`)과 이 운영자의 키로 두 곳을 읽고 씁니다. `publish`는 `_config`를 `expect`와 함께 먼저 쓰고 사이트에 커밋 하나를 만들며 커밋이 실패하면 `_config`를 이전 탭으로 되돌립니다. 키트 자산은 tarball의 `dist/site/`에서 읽고 셸은 `packages/site/src/shell.mjs`의 `createShells`로 만듭니다(번들에 들어감).

## 규칙

- 백엔드에 묶인 대회의 기준 revision은 시트의 `_config`입니다. 대회 폴더의 `applied/`는 사본이라 비교 기준으로 쓰지 않습니다(`event/plan.ts`의 `appliedOf`).
- 사이트 저장소에는 `event.json`(공개 투영), 셸, `notices.json`, `.nojekyll`, `kit/<버전>/`만 씁니다. `roster`, 바인딩, 비밀은 쓰지 않고 시험이 이를 확인합니다.
- 시험은 `test/fake-gh.ts`(파일과 Pages를 기억하는 가짜 GitHub)와 `test/google-fakes.ts`의 가짜 웹 앱으로 돌고 키트 자산은 `packages/site/scripts/build.mjs`의 `writeKit`으로 임시 폴더에 만듭니다.

## M3 B 단계가 실제로 확인할 가정

- git data API(tree, commit, ref)로 만든 커밋을 Pages가 1–2분 안에 반영하는지와 `event.json`을 `cache: no-cache`로 다시 읽을 때 새 revision이 오는지(U16).
- GitHub App의 `pages: write`로 Pages를 켤 수 있는지와 공개 저장소가 필요한지(무료 org).
