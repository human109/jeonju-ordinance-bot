# jeonju-ordinance-agent (Cloudflare Workers 버전)

기존 Node 봇(`../src`)을 Cloudflare Agents로 이전한 것. 하나의 `CouncilAgent`(Durable Object)가
SQLite에 모든 상태를 저장하고, 크론 트리거가 매시 모니터링을 돌리며, 텔레그램은 long polling 대신
웹훅으로 수신한다.

## 구조

- `src/index.js` — Worker 진입점. HTTP 라우팅(`/`, `/telegram`, `/admin/*`) + 크론 `scheduled` 핸들러.
- `src/councilAgent.js` — 에이전트 본체. `monitor()`(조례 변경 감지·알림), `handleTelegramUpdate()`
  (`/search`·`/subscribe`·`/unsubscribe`·`/member`(`/의원`) 명령), `importLegacyState()`(기존 JSON
  상태 이관), `getStatus()`.
- `src/monitorCore.js`, `src/articleDiff.js`, `src/format.js` — 로컬판과 내용이 같은 공용 모듈(함께 수정할 것).
- `src/sqlStore.js` — `monitorCore.js`용 SQLite 저장소.
- `src/lawApi.js`, `src/telegram.js` — 레거시 소스의 이식 (axios → fetch 외 로직 동일).
- `src/config.js` — watchList (레거시 `config.json`과 동일 필드).
- `src/members.json` / `src/members.js` — 전주시의회 의원 36명 프로필(정당·선거구·소속위원회 등) +
  이름/지역구 검색 헬퍼. `scripts/scrapeMembers.mjs`로 로컬 생성(아래 참고).
- `src/speeches.json` / `src/speeches.js` — 의원별 최근 5분자유발언 목록(최대 5건, 최신순) + 조회
  헬퍼. `scripts/scrapeFiveMinuteSpeeches.mjs`로 로컬 생성(아래 참고). `/의원 이름` 조회 시 프로필
  뒤에 자동으로 붙는다.

SQLite 테이블 ⇔ 레거시 JSON 파일 대응: `ordinance_state` ⇔ `state.json`,
`article_snapshots` ⇔ `articles_state.json`, `subscriptions` ⇔ `subscribers.json`.
`item_baselines`·`ordinance_identity`·`deliveries` ⇔ `state.json`의 `__meta`.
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
curl "http://127.0.0.1:8787/"                             # 상태 확인
```

## 배포 절차

```bash
npx wrangler login
npx wrangler secret put LAW_OC
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID          # 콤마 구분 기본 수신자
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET   # 텔레그램 웹훅 검증 전용 랜덤 문자열
npx wrangler secret put ADMIN_API_KEY             # /admin/* 전용. 위 값과 다른 새 랜덤 문자열
npm run deploy
```

> **키 분리**: 이전 버전은 `TELEGRAM_WEBHOOK_SECRET`을 관리자 키로도 썼다. `ADMIN_API_KEY`에 기존 값을
> 재사용하지 말고 새로 만들 것. 없거나 두 값이 같으면 `/admin/*`은 모두 403이다. 기존 웹훅 시크릿도
> 관리자 키로 쓰였으므로 교체를 권장하며, 교체 후에는 `/admin/set-webhook`을 다시 호출해야 한다.

> **호출 한도**: 항목마다 전체 페이지(100건씩)를 조회하므로 조례가 많으면 실행당 외부 요청이 수십 건
> 이상이 된다. 사용 중인 Workers 플랜의 서브리퀘스트 한도를 확인하고, 부족하면 `LIST_MAX_PAGES`(기본 200)와
> `ARTICLE_BACKFILL_LIMIT`(기본 20) 변수로 줄인다. 단, 페이지 상한에 걸린 항목은 기준선이 완료되지 않는다.

배포 후 1회 설정:

1. **기존 상태 이관** (재베이스라인 없이 이어받기, 구독자 유지):
   ```bash
   # 레거시 봇 디렉터리에서 state.json / articles_state.json / subscribers.json을 합쳐 전송
   curl -X POST https://<worker-url>/admin/import \
     -H "x-admin-key: <ADMIN_API_KEY>" -H "content-type: application/json" \
     -d '{"state": <state.json 내용>, "articlesState": <articles_state.json 내용>, "subscribers": <subscribers.json 내용>}'
   ```
   이관하지 않으면 첫 크론 실행이 새 베이스라인을 잡는다(알림 없음). 둘 다 안전하다.
2. **텔레그램 웹훅 등록** (이후 레거시 봇의 long polling과 충돌하므로 레거시 봇은 중지):
   ```bash
   curl -X POST https://<worker-url>/admin/set-webhook -H "x-admin-key: <ADMIN_API_KEY>"
   ```
   레거시 방식으로 되돌리려면 텔레그램 API로 `deleteWebhook`을 호출하면 된다.

## 엔드포인트

| 경로 | 인증 | 설명 |
|---|---|---|
| `GET /how` | 없음 | 알림 동작 원리 설명 페이지 (HTML) |
| `GET /` | 없음 | 상태 요약 (베이스라인 여부, 마지막 실행, 카운트) |
| `POST /telegram` | 텔레그램 `secret_token` 헤더 | 웹훅 수신 |
| `POST /admin/run-monitor` | `x-admin-key` | 모니터링 1회 수동 실행 (`npm run once` 대응) |
| `POST /admin/import` | `x-admin-key` | 레거시 JSON 상태 이관 |
| `POST /admin/set-webhook` | `x-admin-key` | 텔레그램 웹훅을 이 Worker로 등록 |
