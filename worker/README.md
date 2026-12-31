# jeonju-ordinance-agent (Cloudflare Workers 버전)

기존 Node 봇(`../src`)을 Cloudflare Agents로 이전한 것. 하나의 `CouncilAgent`(Durable Object)가
SQLite에 모든 상태를 저장하고, 크론 트리거가 매시 모니터링을 돌리며, 텔레그램은 long polling 대신
웹훅으로 수신한다.

## 구조

- `src/index.js` — Worker 진입점. HTTP 라우팅(`/`, `/recent`, `/search`, `/minutes`, `/api/*`, `/status`, `/telegram`, `/admin/*`) + 크론 `scheduled` 핸들러.
- `src/councilAgent.js` — 에이전트 본체. `monitor()`(조례 변경 감지·알림), `handleTelegramUpdate()`
  (`/search`·`/subscribe`·`/unsubscribe`·`/member`(`/의원`) 명령), `importLegacyState()`(기존 JSON
  상태 이관), `getStatus()`.
- `src/monitorCore.js`, `src/articleDiff.js`, `src/format.js`, `src/subscriptions.js` — 로컬판과 내용이 같은 공용 모듈(함께 수정할 것).
- `src/sqlStore.js` — `monitorCore.js`용 SQLite 저장소.
- `src/recent.js` — 최근 변경된 조례 페이지(`/recent`)와 상세(`/recent/:id`)의 항목별 기록 병합, HTML.
- `src/layout.js` — 모든 페이지의 공통 틀: 색·글꼴, 상단 메뉴, 검색창, 지연 안내 문구, 404 페이지. `src/home.js`는 메인(`/`), `src/guide.js`는 소개 페이지(`/about`) (`ARCHITECTURE.md` 2.15).
- `src/articleText.js` — 조문 전문의 항·호·목 줄바꿈과 바뀐 말 강조(보여줄 때만 적용, 저장된 본문은 그대로).
- `src/seo.js` / `src/describe.js` — 검색엔진용 머리말·구조화 데이터·robots.txt·sitemap.xml·llms.txt와 문장형 요약 (`ARCHITECTURE.md` 2.13). 정식 주소는 `src/config.js`의 `SITE_URL`.
- `src/config.js` — 감시 목록과 `TELEGRAM_BOT_NAME`. 봇 이름(@ 없이)을 넣으면 소개와 최근 변경에 "텔레그램으로 알림 받기" 버튼이 나오고, 비어 있으면 숨긴다.
- `src/expand.js` — `/recent`, `/search`, `/minutes` 카드를 페이지 이동 없이 펼치고 🔗로 상세 주소를 복사하는 브라우저 스크립트 (`ARCHITECTURE.md` 2.10).
- `src/regions.js` — `/recent`에 보여줄 지역과 기관명 매핑(화면 전용, 알림 설정과 별개).
- `src/cache.js` — `/recent`, `/search`, `/minutes` 계열의 5분 메모리 캐시.
- `src/search.js` / `src/searchPage.js` / `src/searchNav.js` — 저장된 조례명 검색(웹·API·봇 공용), 조례와 회의록을 함께 보여주는 `/search` 페이지, 종류 탭과 주소 (`ARCHITECTURE.md` 2.9, 2.14).
- `src/minutesSearch.js` / `src/minutesPage.js` / `src/minutesLinks.js` / `src/minutesText.js` — 회의록 탭(`/minutes`)의 목록·검색, 화면, 조례 연결, 색인 글자 규칙
  (`ARCHITECTURE.md` 2.12). 자료(`assets/minutes-data/`, 약 360MB)는 커밋하지 않고 `wrangler deploy`와 `wrangler dev`가 직전에 `../minutes/`에서 만든다(약 30초).
- `src/searchTerms.json` — 생활어 사전(예: 유기견 → 동물보호·유기동물). 낱말을 더하면 `test_search.js`와 `test_unified_search.js`가 형식과 소음을 검사한다.
- `src/bills.json` / `src/bills.js` — 전주시의회·완주군의회 회의록의 조례 안건 정보와, 공포된 조례에 관련 회의를 잇는 규칙
  (`ARCHITECTURE.md` 2.6). JSON은 저장소 루트에서 `node scripts/extractBills.mjs`로 만든다.
- `src/why.json` / `src/why.js` — 회의록을 근거로 미리 써 둔 "왜 만들어졌나·바뀌었나" 요약과 표시 규칙 (`ARCHITECTURE.md` 2.7).
  Worker는 LLM을 부르지 않는다. 고친 뒤에는 저장소 루트에서 `node scripts/reviewWhy.mjs`를 실행한다.
- `src/lawApi.js`, `src/telegram.js` — 레거시 소스의 이식 (axios → fetch 외 로직 동일. 실시간 검색 함수는 없다).
- `src/config.js` — watchList (레거시 `config.json`과 동일 필드). 전북·전주·완주. 완주는 `optIn`이라
  기본 수신자에게 가지 않고 `/subscribe 완주`처럼 직접 구독한 사람에게만 간다. 전북은 `orgName`으로 도 자체 조례만 다룬다.
- `src/members.json` / `src/members.js` — 전주시의회 의원 36명 프로필(정당·선거구·소속위원회 등) +
  이름/지역구 검색 헬퍼. `scripts/scrapeMembers.mjs`로 로컬 생성(아래 참고).
- `src/speeches.json` / `src/speeches.js` — 의원별 최근 5분자유발언 목록(최대 5건, 최신순) + 조회
  헬퍼. `scripts/scrapeFiveMinuteSpeeches.mjs`로 로컬 생성(아래 참고). `/의원 이름` 조회 시 프로필
  뒤에 자동으로 붙는다.

SQLite 테이블 ⇔ 레거시 JSON 파일 대응: `ordinance_state` ⇔ `state.json`,
`article_snapshots` ⇔ `articles_state.json`, `subscriptions` ⇔ `subscribers.json`,
`ordinance_changes` ⇔ `recent_changes.json`(이관 대상 아님. 첫 실행이 최근 90일 공포분으로 채운다),
`change_comparisons` ⇔ `change_comparisons.json`(감지한 변경의 조문 비교. 역시 이관 대상 아님).
`item_baselines`·`item_progress`·`ordinance_identity`·`deliveries` ⇔ `state.json`의 `__meta`.
최초 실행 보호막(베이스라인만 저장, 알림 없음)은 감시 항목별로 `item_baselines`에 기록한다.

## 의원 데이터 (정적, 로컬 스크래핑)

`council.jeonju.go.kr`은 Cloudflare Workers의 해외 egress IP를 차단하므로(로컬 IP에서는 정상 동작),
의원 프로필과 5분자유발언 데이터는 **Worker가 직접 조회하지 않고** 로컬에서 스크립트로 한 번 수집해
정적 JSON으로 저장소에 커밋해 둔다. 의정활동(임기·위원회 개편, 새 발언)이 있을 때마다 수동으로
재실행 후 재배포해야 최신 상태가 반영된다.

```bash
node scripts/scrapeMembers.mjs > src/members.json                # 의원 프로필 + 소속위원회
node scripts/scrapeFiveMinuteSpeeches.mjs > src/speeches.json    # 의원별 최근 5분자유발언 (최대 5건)
npm run deploy
```

`scrapeFiveMinuteSpeeches.mjs`는 `src/members.json`의 의원별 `fCode`를 읽어
`five1.html?daesu=&fmcode=<fCode>`를 조회하므로, 의원 명단이 먼저 최신이어야 한다(둘을 함께 갱신할
때는 `scrapeMembers.mjs`를 먼저 실행).

## 로컬 개발

```bash
npm install
cp .dev.vars.example .dev.vars   # 값 채우기 (로컬 테스트 시 TELEGRAM_BOT_TOKEN은 더미 권장 — 실제 발송 방지)
npm run dev                      # wrangler dev --test-scheduled
curl "http://127.0.0.1:8787/__scheduled?cron=0+*+*+*+*"   # 크론 수동 발화
curl "http://127.0.0.1:8787/status"                       # 상태 확인
```

## 배포 절차

```bash
npx wrangler login
npx wrangler secret put LAW_OC
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID          # 콤마 구분 기본 수신자
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET   # 텔레그램 웹훅 검증 전용 랜덤 문자열
npx wrangler secret put ADMIN_API_KEY             # (선택, 권장) /admin/* 전용. 위 값과 다른 새 랜덤 문자열
npm run deploy
```

> **관리자 키**: `ADMIN_API_KEY`가 있으면 그 값만 `/admin/*`에서 받는다. 없으면 기존처럼
> `TELEGRAM_WEBHOOK_SECRET`을 관리자 키로 받고 경고 로그를 남긴다. 한 값이 새면 웹훅과 관리자 API가 함께
> 뚫리므로 서로 다른 값으로 분리하기를 권장한다(필수 아님).

### Free 플랜 요청 예산

Free 플랜은 호출당 외부 요청이 50개다. 크론 1회의 법제처·텔레그램 요청을 모두 세어 기본 45개에서 멈추고,
남은 일은 다음 실행이 이어받는다. 설계와 계산 근거는 [ARCHITECTURE.md](../ARCHITECTURE.md) 3.5 참고.

| 변수 | 기본값 | 의미 |
|---|---|---|
| `MAX_EXTERNAL_REQUESTS` | 45 | 실행당 외부 요청 상한. 0은 무제한(유료 플랜에서만). 10 미만은 권장하지 않음 |
| `LIST_MAX_PAGES` | 6 | 실행당·항목당 목록 페이지 상한(100건/페이지, 첫 페이지 포함) |
| `ARTICLE_BACKFILL_LIMIT` | 10 | 실행당 조문 저장 건수 |

### 배포 전 확인할 것

자동 테스트는 모두 가짜 API로 돌았다. 아래는 실제 환경에서 확인해야 한다.

1. **지역 코드**: 법제처 API에서 `org=6540000`이 전북 조례를 반환하는지, `totalCnt`가 상식적인 수인지 확인한다.
   코드가 틀려 0건이 와도 오류 없이 기준선이 완료된다. 전주(`sborg=4641000`)와 완주(`sborg=4721000`)는 아래 "시군 코드 확인"을 따른다. 결과가 이상한 시군은 조례명 검색
   (`sborg` 대신 `query: '완주군'`)으로 바꾼다. 이름에 시군 이름이 없는 조례는 놓치지만 알림이 끊기지는 않는다.
2. **리다이렉트**: `https://www.law.go.kr/DRF/...`가 다른 주소로 리다이렉트되는지 확인한다. Cloudflare는
   리다이렉트도 외부 요청으로 세지만 예산 집계에는 잡히지 않는다. 리다이렉트된다면 최종 주소를 직접 호출하도록
   고치거나 `MAX_EXTERNAL_REQUESTS`를 20 정도로 낮춘다.
3. **SQLite 일일 쓰기·읽기 한도**: 기준선 수집 중에는 조례 1건당 행을 여러 개(인덱스 포함 약 4개로 추정) 쓴다.
   첫날에는 Cloudflare 대시보드에서 Durable Objects 사용량이 Free 한도 안인지 확인하고, 가까우면
   `LIST_MAX_PAGES`를 3 정도로 낮춘다.

배포 후에는 `GET /status`에서 `scan`(항목별 진행 페이지), `baselines`(완료 시각), `lastRun.requests`(사용한 요청 수)를
보고, 기준선이 끝나면 `trackedOrdinances`가 세 항목의 `totalCnt` 합과 비슷한지 확인한다.
이 값과 `subscriptions`는 저장된 행을 모두 세므로, 감시 목록에서 뺀 항목(`ARCHITECTURE.md` 2.16)의 기록이 남아 있으면 그만큼 크다.

**시군 코드 확인** (전주 `4641000`, 완주 `4721000`은 법제처 API로 확인하지 않은 값이다). 코드가 틀리면 전주 알림이 오류 없이 끊기므로
배포 직후 `POST /admin/run-monitor`를 한 번 실행하고 본다:

1. `GET /status`의 `scan["전주시 전체 조례"].totalPages`와 `scan["완주군 전체 조례"].totalPages`(100건 단위).
   0이면 없는 코드다. 전북 항목의 `totalPages`와 같으면 `sborg`가 무시돼 도 전체가 온 것이다. 둘 다 아니면 다음을 본다.
   `lastRun.failedItems`에 그 항목이 있으면 조회 실패이므로 판단하지 말고 다시 실행한다.
2. `GET /api/recent?region=완주`에 완주군 조례가 보이는지 본다. 최근 90일 공포분이 없으면 비어 있을 수 있다. 실행 직후에는 최대 5분
   이전 결과(캐시)가 나올 수 있다.
3. `GET /api/recent?region=전주`에 조례명에 "전주시"가 없는 조례가 새로 보이는지 확인한다. 이 목록은 기관명으로 거르고 전환 전
   기록도 나오므로, `orgName`이 모두 전주시라거나 전주시 조례가 보인다는 것은 코드가 맞다는 증거가 안 된다.

코드가 틀렸으면 `src/config.js`의 그 항목을 `query`로 되돌려 다시 배포한다. 이때도 기준선은 무음으로 다시 잡힌다.

조문 비교 저장은 배포 후 실제 개정 알림이 왔을 때 확인한다:

1. `GET /api/recent`에서 그 조례의 `kind`가 `amended`, `comparison.status`가 `compared`인지 보고 `id`를 복사한다.
2. `GET /api/recent/<id>`의 `articles` 수가 텔레그램의 "변경된 조문 (N건)"과 같은지, 앞에서부터 5개의 조문 번호·구분·
   `preview`가 메시지와 같은지 확인한다. `preview`의 `{+추가+}`는 메시지에서 굵게, `[-삭제-]`는 취소선으로 보인다.
3. `url`의 국가법령정보센터 원문에서 한 조문을 골라 `after`와 비교한다.
4. 메시지에 조문 요약이 없으면 `status`가 `unchanged`·`no_previous`·`no_articles`·`pending` 중 하나여야 한다.
   `pending`은 다음 크론 뒤에 다시 본다. 본문 조회 실패로 요약 없이 발송했다면 나중에 `compared`로 바뀌는 것이 정상이다.
5. `GET /status`에서 `lastRun.requests.used`가 45 이하인지, `databaseBytes`가 급격히 늘지 않는지 본다.

관련 회의 연결률은 실제 공포 목록으로 확인한다 (저장소에는 이 목록이 없다):

1. `GET /api/recent?region=전주`를 `nextCursor`가 `null`이 될 때까지 `&cursor=<nextCursor>`로 받아 `{"items": [...]}` 하나로 합쳐 저장한다.
2. 저장소 루트에서 `node scripts/extractBills.mjs --verify <파일>`을 실행한다. 연결된 조례, 연결되지 않은 가결 안건과 이유, 연결률이 나온다.
   기록을 시작하기 90일보다 전에 공포된 조례는 목록에 없어 미연결로 나온다.
3. `연결` 줄마다 조례 원문의 공포일·개정 내용과 회의록 안건이 맞는지 사람이 확인한다.

`/recent` 지역 표시와 캐시는 배포 후 이렇게 확인한다:

1. `GET /api/recent?region=전북`의 `orgName`이 모두 `전북특별자치도`이고, `region=전주`는 모두 전주시인지 본다.
2. `GET /api/recent`에 다른 시군(군산시 등)이 없고, `items`가 30건 또는 저장된 만큼인지 본다. 있어야 할 기관이 빠졌으면 법제처의
   기관명 표기가 `src/regions.js`와 다른 것이므로 `orgNames`에 추가한다. "다음 30건 더 보기"를 끝까지 눌러 본 건수가 화면의 "전체 N건"과 같은지 본다.
3. `curl -sD - -o /dev/null <worker-url>/recent`에 `cache-control: public, max-age=…`(300 이하)가, `/status`에는 `no-store`가 있는지 본다.

카드 펼치기는 배포 후 휴대폰에서 이렇게 확인한다:

1. `/recent`에서 조례명을 눌러 주소가 바뀌지 않고 카드 안에 상세가 펼쳐지는지, 다시 누르거나 맨 아래 "접기"를 누르면 접히는지 본다.
   "왜 만들어졌나"(제정)·"왜 바뀌었나"(개정)·"왜 폐지됐나"(폐지)·"관련 회의" 표시는 펼치면서 그 구역으로 가야 한다.
2. 🔗를 누르면 이동하지 않고 "링크 복사됨"이 잠깐 보이는지, 붙여 넣은 주소(`https://…/recent/<id>`)를 새 탭에서 열면 같은 내용이
   나오는지 본다. 텔레그램·카카오톡 안의 브라우저에서도 눌러 보고, 복사가 안 되면 카드에 주소가 나와야 한다.
3. `/search?q=주차장`에서 변경 이력이 있는 결과는 상세가, 없는 결과는 "기록된 변경 이력 없음"이 적혀 있고 조례명이 원문을 새 탭으로 여는지, 📄가 카드마다 하나인지 본다.
   📄를 누르면 카드가 펼쳐지지 않고 국가법령정보센터 원문이 새 탭으로 열려야 한다.
4. 목록을 연 뒤 비행기 모드로 아직 펼치지 않은 카드를 눌러 실패 안내와 상세 페이지 링크가 나오는지 본다.
5. 브라우저의 JavaScript를 끄고 조례명과 🔗를 누르면 상세 페이지로 이동하는지 본다.

조례 검색은 배포 후 이렇게 확인한다:

1. `GET /status`의 `search`를 본다. `ordinances`(검색되는 조례 수)가 0이 아니고, `titled`(제목이 채워진 수)가 매시 늘어 `ordinances`와
   같아지면 끝이다. 걸리는 시간은 `scan`의 항목별 `(totalPages - 1) ÷ 5`시간 중 가장 긴 것이 기준이다. `pendingAlerts`가 100건 이상인
   항목은 대기열이 줄 때까지 멈춘다.
2. `/search?q=유기견`에 전주시 동물 관련 조례와 가축사육 제한 조례가 나오는지 본다. 제목이 덜 채워졌으면 띄어쓰기 없이 보인다.
   아래에 유기견 발언이 함께 나오고, 조례·회의록 탭과 지역 필터가 검색어를 유지하는지도 본다.
3. 봇에서 `/search 유기견`을 보내 구독 지역 조례가 먼저 나오고, 회의록 발언과 "웹에서 조례와 회의록 모두 보기" 링크가 열리는지 본다.
4. `npx wrangler tail`의 `[Search]` 줄에 건수만 있는지 본다.
5. 배포 직후 하루는 대시보드에서 Durable Objects 행 쓰기가 Free 한도 안인지 본다. 인덱스를 만들 때 `trackedOrdinances`만큼, 제목을
   채울 때 세 지역 조례 1건당 5행 안팎(추정)을 한 번 쓴다.

회의록 탭은 배포 후 이렇게 확인한다:

1. 첫 배포는 정적 자산 약 7,300개를 올리므로 평소보다 오래 걸린다. 출력에 자산 업로드 오류가 없는지 본다.
2. `/minutes?q=유기견`에 발언이 나오고 카드를 펼치면 발언 전체가 보이는지 본다. "회의록을 불러오지 못했습니다"가 나오면 `npx wrangler tail`의 `[Minutes]` 줄을 본다.
3. 대시보드에서 CPU 시간 초과(1102)가 없는지, Durable Objects 사용량(요청, GB-초)이 Free 한도 안인지 본다.

배포 후 1회 설정:

1. **기존 상태 이관** (재베이스라인 없이 이어받기, 구독자 유지):
   ```bash
   # 레거시 봇 디렉터리에서 state.json / articles_state.json / subscribers.json을 합쳐 전송
   curl -X POST https://<worker-url>/admin/import \
     -H "x-admin-key: <관리자 키>" -H "content-type: application/json" \
     -d '{"state": <state.json 내용>, "articlesState": <articles_state.json 내용>, "subscribers": <subscribers.json 내용>}'
   ```
   이관하지 않으면 첫 크론 실행이 새 베이스라인을 잡는다(알림 없음). 둘 다 안전하다.
2. **텔레그램 웹훅 등록** (이후 레거시 봇의 long polling과 충돌하므로 레거시 봇은 중지):
   ```bash
   curl -X POST https://<worker-url>/admin/set-webhook -H "x-admin-key: <관리자 키>"
   ```
   레거시 방식으로 되돌리려면 텔레그램 API로 `deleteWebhook`을 호출하면 된다.

## 밀린 알림 정리

변경이 한꺼번에 몰리면 알림이 매시 나뉘어 나간다. 그냥 두면 수신자마다 변경당 한 번씩 받고 끝난다. 받지 않으려면:

1. `GET /status`에서 `scan`의 `pendingAlerts`(항목별 대기 건수, 여러 항목에 걸린 조례는 겹쳐 센다)를 확인한다.
2. `GET /api/recent` 응답을 파일로 저장해 보내지 않을 변경 목록을 남긴다. 30건씩이므로 `nextCursor`가 `null`이 될 때까지 `?cursor=<nextCursor>`로 이어 받는다.
3. 정각 크론과 겹치지 않는 시간에 한 번 실행한다. **모든 수신자에게 적용되며 되돌릴 수 없다.**
   ```bash
   curl -X POST https://<worker-url>/admin/skip-pending -H "x-admin-key: <관리자 키>"
   ```
4. 응답의 `changesSkipped`가 건너뛴 변경 수다. `/status`의 `pendingAlerts`가 0인지 확인한다. `failedItems`에 나온 항목의
   대기열은 그대로 남으므로 다시 실행한다.

`failedItems`는 목록 조회가 실제로 실패한 항목이다. 첫 페이지 조회는 알림보다 먼저 하므로, `requests`가 45/45여도 예산 소진이 원인이
아니다. 실패 이유는 Worker 로그의 `[LawAPI] Failed to fetch` 줄에 있다.

데이터를 지우지 않고 "확인한 변경"으로 확정만 한다. 변경 기록은 `/recent`에 남고, 그 실행에서 새로 찾은 변경은 평소처럼 알린다.

같은 알림이 두 통씩 오면 `lastRun`의 `alertsSent` ÷ (`changes` − `pendingChanges`)를 본다. 2 안팎이면 수신 대상이 두 곳이다.
`TELEGRAM_CHAT_ID`의 목록과, 각 대화방에서 `/subscribe`를 보내면 나오는 ✅ 표시(구독)를 비교해 한쪽을 뺀다.

**기관명 필터(`orgName`) 배포 후 확인**: 전북 대기열의 시군 조례는 그 항목의 첫 페이지 조회가 성공한 첫 실행에서 보내지 않고
정리되므로 `/admin/skip-pending`이 필요 없다. `lastRun.outOfScopeCleared`가 정리한 건수다. `lastRun.orgNameUnmatched`에 항목이 있으면
최신 100건에 그 기관의 조례가 하나도 없다는 뜻이다. 계속되면 `/api/recent`의 `orgName`과 비교해 설정한 이름이 맞는지 확인한다.

**메시지 머리의 항목 이름은 중복의 근거가 아니다.** `orgName` 필터 이전에는 전북·전주에 함께 걸린 조례가 보통 `전북특별자치도 전체 조례` 이름으로 갔다.
전북 목록 조회가 실패한 실행에서는 대기열에 남은 전주 조례가 `전주시 전체 조례` 이름으로 갔다. 지금은 항상 전주 이름으로 간다. 먼저 두 메시지의 조례명과
공포번호가 모두 같은지 본다. 하나라도 다르면 밀린 알림이 이어서 나간 것이다.

**같은 대화방에 같은 알림(조례명·공포번호 일치)이 두 번 온 경우**: 발송 이력의 키는 `수신자 + 조례 + 공포일자-공포번호`이고 감시 항목은
들어 있지 않다. 항목마다 자치법규ID나 기관명이 다르게 조회돼도 같은 일련번호·공포 건이면 같은 조례로 본다.
이력은 변경 확정과 별개로 한 명에게 보낼 때마다 저장하므로, 한도 때문에 일부만 받은 변경도 받은 곳에는 다시 가지 않는다.
두 메시지의 시각과 앞 실행의 Worker 로그(`[Monitor] {…}` 요약 줄)로 원인을 가른다. 로그 보관 기간이 짧으니 먼저 확인한다.

- 같은 실행에서 몇 초 간격: 한 대화방이 `@이름`과 숫자 id로 이중 등록돼 있었다. 지금은 코드가 걸러 내지만 등록도 하나로 정리한다.
- 다른 실행, 앞 실행의 `alertsFailed`가 0보다 크고 `[Telegram] No response` 줄이 있음: 텔레그램은 받았지만 응답이 오지 않아 다시 보냈다.
  한 대화방이 두 건 연속 실패하면 그 실행에서는 멈추므로, 계속 응답이 없었다면 중복은 대화방당 최대 2건이다.
- 다른 실행, 앞 실행의 요약 줄이 없음: 발송 직후 실행이 끊겼다. 중복은 실행당 최대 1건이다.
- 다른 실행, 앞 실행이 정상(`alertsFailed` 0)이거나 중복이 위 건수보다 많음, 또는 `alertsSent`보다 많이 도착: 발송 이력을 공유하지 않는
  다른 봇(로컬 `npm start`, 다른 이름으로 배포한 Worker)이 같은 토큰으로 보내는지 의심한다. 웹훅을 등록해도 로컬 봇의 발송은 멈추지
  않는다. 그 봇을 끄고, 찾지 못하면 BotFather에서 토큰을 재발급해 Worker에만 넣는다.

## 엔드포인트

| 경로 | 인증 | 설명 |
|---|---|---|
| `GET /` | 없음 | 메인 (HTML, 5분 캐시). 검색창, 최근 변경 10건, 지역별 `/recent` 링크 |
| `GET /about` | 없음 | 소개 페이지 (HTML). 동작 원리와 기술 설명은 접혀 있다 |
| `GET /how`, `GET /how/` | 없음 | `/about`으로 리다이렉트 (301, 예전 주소 호환) |
| `GET /recent` | 없음 | 최근 변경된 조례 목록 (HTML, 공포일자 최신순 30건씩, 5분 캐시). `?region=전북\|전주\|완주`, 없으면 전체. `?why=1`이면 이유 요약이 있는 조례만. `?cursor=`는 다음 페이지 위치(잘못된 값이면 첫 페이지). 전북은 도 자체 조례만 |
| `GET /api/recent` | 없음 | 위 목록의 JSON. `region`·`cursor` 동일, 모르는 지역이나 잘못된 `cursor`는 400. `total`은 그 지역의 전체 건수, `nextCursor`는 다음 페이지용이며 마지막이면 `null`. `kind`: `new`(신규 감지) / `amended`(개정 감지) / `recent`(최근 공포, `detectedAt`은 `null`). 지역은 `orgName`으로 정하며 `regions`(원소 하나)와 화면 문구 `regionLabel`로 준다. 항목마다 상세 조회용 `id`와 `comparison: { status, articleCount }`가 있고 조문 전문은 없다. `meetings`는 관련 회의 배열(`meeting`·`date`·`billTitle`·`proposer`·`result`·`url`)로, 전주 외 지역이나 확실하지 않은 경우 빈 배열. `why`는 회의록 요약 `{ reasonFound, proposal, review }`로 문장마다 `text`와 `sources`(`speaker`·`meeting`·`date`·`url`)가 있고, 요약이 없으면 `null` |
| `GET /api/recent/:id` | 없음 | 변경 한 건의 상세 JSON. `comparison.articles`에 조문별 `type`·`preview`·`before`·`after`. `status` 값은 `ARCHITECTURE.md` 2.5 참고. 없는 `id`는 404 |
| `GET /recent/:id` | 없음 | 위 상세의 HTML (바뀐 조문, 원문 링크, 요약, 관련 회의). 공유용 주소. `?panel=1`이면 목록 카드 안에 펼칠 HTML 조각만 준다 |
| `GET /search` | 없음 | 조례·회의록 통합 검색 페이지 (HTML, 5분 캐시). `?q=`는 2~50자, `?region=`은 `/recent`와 동일, `?type=ordinance`면 조례만, `?type=minutes`면 `/minutes`로 이동 |
| `GET /minutes` | 없음 | 회의록 목록과 검색 (HTML). `?q=` 2~50자, `?region=전북\|전주\|완주`, `?kind=agenda\|speaker\|speech`, `?page=` |
| `GET /minutes/:id` | 없음 | 회의의 안건 목록(`<회의 id>`), 안건이나 발언 하나(`<회의 id>-<번호>`). `?panel=1`이면 카드 안에 펼칠 조각 |
| `GET /robots.txt`, `/sitemap.xml`, `/llms.txt`, `/og.png` | 없음 | 검색엔진과 AI 검색, 공유 미리보기용. sitemap은 한 시간 캐시, 자료를 못 읽으면 503 |
| `GET /api/search` | 없음 | 위 검색의 JSON. 검색어가 짧거나 길거나 모르는 지역·종류면 400. `type=ordinance`가 아니면 `minutes`에 회의록 결과(`total`·`isEstimate`·`counts`·`relatedTerms`·`items` 최대 5건)가 있고, 찾지 못했으면 `{ unavailable: region\|short\|error }`다. 나머지는 조례 결과다. `total`(전체 건수), `limit`(50), `items`(`title`·`titlePending`·`region`·`regionLabel`·`promDate`·`url`·`match`: `title`/`related`·`history`), `relatedTerms`(함께 찾은 용어), 0건일 때 `totalAllRegions`와 `hints`. `history`는 `/recent/:id`로 이어지는 변경 최대 5건이며 `why`와 `meetings`(건수)는 있을 때만 값이 있다 |
| `GET /status` | 없음 | 상태 요약 (베이스라인 여부, 마지막 실행, 카운트) |
| `POST /telegram` | 텔레그램 `secret_token` 헤더 | 웹훅 수신 |
| `POST /admin/run-monitor` | `x-admin-key` | 모니터링 1회 수동 실행 (`npm run once` 대응) |
| `POST /admin/skip-pending` | `x-admin-key` | 밀린 알림을 보내지 않고 확정 (위 "밀린 알림 정리" 참고) |
| `GET /admin/tracked` | `x-admin-key` | 추적 중인 조례 목록 JSON (읽기 전용, 알림 점검용). `item_key`·`ordinance_id`·`prom_key`·`title`·`org_name`(공백 없음). 구독자 정보는 없다. 테이블 전체를 읽으므로 필요할 때만 쓴다 |
| `POST /admin/import` | `x-admin-key` | 레거시 JSON 상태 이관 |
| `POST /admin/set-webhook` | `x-admin-key` | 텔레그램 웹훅을 이 Worker로 등록 |
