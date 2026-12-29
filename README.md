# 전주 조례 알림 봇

[법제처 국가법령정보 Open API](https://open.law.go.kr)로 지자체 자치법규(조례)의 **제정·개정**을 감지해 텔레그램으로 알려주는 봇입니다. 알림에는 어떤 조문이 바뀌었는지(신설/개정/삭제, 단어 단위 diff)가 함께 들어갑니다. 전주시의회 회의록을 마크다운으로 보관하는 스크립트도 포함돼 있습니다.

> 📖 **알림이 어떻게 발송되는지 그림으로 보기**: https://jeonju-ordinance-agent.human109.workers.dev/

## 주요 기능

- **조례 변경 감지**: `watchList`에 지정한 지자체·키워드의 조례를 주기적으로 조회하고, 공포일자/공포번호가 바뀌면 알립니다.
- **변경 조문 요약**: 직전 스냅샷과 비교해 바뀐 조문만 `{+추가+}` / `[-삭제-]` 표시로 보여줍니다.
- **텔레그램 명령어**
  - `/search`(`/검색`) 키워드: 조례 검색 (Worker판은 저장된 조례명과 전주·완주 회의록 통합 검색 + 생활어 사전, 웹 `/search` 페이지도 있음)
  - `/subscribe`(`/구독`) [번호|지역|all]: 지역별 알림 구독 (예: `/subscribe 창원`)
  - `/unsubscribe`(`/구독취소`) [번호|지역|all]: 구독 취소
- **첫 실행 보호**: 감시 항목마다 처음에는 현재 조례를 기준선으로만 저장하고 알림은 보내지 않습니다. 나중에 추가한 항목도 같습니다.
- **회의록 아카이브**: 전주시의회와 완주군의회 회의록을 `minutes/`에 마크다운으로 저장합니다. 웹의 회의록 탭(`/minutes`)에서 안건과 발언을 검색할 수 있습니다.
- **Cloudflare Workers 버전**(`worker/`): 같은 봇을 서버리스로 운영하는 버전입니다. 의원 프로필 조회(`/의원`)도 지원합니다.

## 구성

```
src/                 Node.js 봇 (스케줄러 + 텔레그램 리스너)
scripts/             회의록 스크래퍼 (scrapeMinutes.mjs), 조례 안건 추출 (extractBills.mjs), 요약 근거 검사 (reviewWhy.mjs)
minutes/             수집된 회의록 (제<대수>대/제<회기>회/*.md)
worker/              Cloudflare Workers(Durable Object) 이식 버전
test_*.js            axios를 모킹하는 단독 실행 테스트 스크립트
```

## 빠른 시작 (Node.js 봇)

필요 환경: Node.js 16 이상

```bash
npm install
cp config.example.json config.json
```

### 1. 준비물

1. **법제처 Open API 인증키(OC)**: [open.law.go.kr](https://open.law.go.kr)에서 발급받고, 호출하는 서버의 IP/도메인을 등록해야 합니다. 미등록 IP에서는 `사용자 정보 검증에 실패하였습니다.`가 반환됩니다.
2. **텔레그램 봇 토큰**: [@BotFather](https://t.me/BotFather)에서 봇을 만들어 발급받습니다.
3. **chat_id**: 봇에게 아무 메시지나 보낸 뒤 `npm run chatid`를 실행하면 확인할 수 있습니다.

### 2. `.env` 만들기

```env
LAW_OC=발급받은_인증키
TELEGRAM_BOT_TOKEN=봇_토큰
TELEGRAM_CHAT_ID=123456789,-1001234567890   # 기본 수신자, 콤마로 여러 개
CRON_SCHEDULE=0 * * * *                      # 기본값: 매시 정각
MAX_EXTERNAL_REQUESTS=0                      # 선택: 실행당 외부 요청 상한. 0(로컬 기본값)은 무제한
LIST_MAX_PAGES=200                           # 선택: 실행당·항목당 최대 조회 페이지(100건씩, 최소 2)
ARTICLE_BACKFILL_LIMIT=20                    # 선택: 실행당 저장할 기준선 조문 건수
```

### 3. `config.json` 설정

```json
{
  "watchList": [
    {
      "name": "전주시 전체 조례",
      "org": "6540000",
      "sborg": "4641000",
      "knd": "30001",
      "display": 50
    },
    {
      "name": "전주시 청소년 관련",
      "org": "6540000",
      "query": "전주시 청소년",
      "chatIds": ["123456789"]
    }
  ]
}
```

| 필드 | 설명 |
|------|------|
| `name` | 항목 이름. 상태 저장과 구독의 키로 쓰입니다. |
| `org` | 광역 지자체 코드 |
| `sborg` | 기초 지자체 코드 (선택) |
| `orgName` | 지자체기관명이 이 값과 같은 조례만 알립니다(공백 무시, 선택). `org`만 넣으면 관할 시군 조례까지 오므로, 도 자체 조례만 받으려면 꼭 넣습니다. |
| `query` | 검색 키워드 (선택) |
| `knd` | 법령 종류 코드, `30001`은 조례 (선택) |
| `display` | 이전 버전이 한 번에 조회하던 개수 (선택). 지금은 항상 전체 페이지를 조회하며, 이전 상태를 이어받을 때만 씁니다. |
| `region` | `/subscribe 창원`처럼 지역 이름으로 구독할 때 쓰는 짧은 이름 (선택) |
| `optIn` | `true`면 기본 수신자에게 보내지 않고, 직접 구독한 사람(과 `chatIds`)에게만 보냅니다. (선택) |
| `chatIds` | 이 항목의 알림을 받을 chat_id 배열. 없으면 `.env`의 기본 수신자를 씁니다. |

Worker판은 전북(`6540000` + `orgName: "전북특별자치도"`), 전주(`6540000` + `sborg: "4641000"`), 완주(`6540000` + `sborg: "4721000"`), 경남(`6480000` + `orgName: "경상남도"`), 창원(`6480000` + `sborg: "5670000"`)을 감시합니다. 로컬판에 경남·창원·완주를 넣으려면 `watchList`에 추가합니다.

```json
{ "name": "경상남도 전체 조례", "region": "경남", "org": "6480000", "orgName": "경상남도", "knd": "30001", "optIn": true },
{ "name": "창원시 전체 조례", "region": "창원", "org": "6480000", "sborg": "5670000", "knd": "30001", "optIn": true },
{ "name": "완주군 전체 조례", "region": "완주", "org": "6540000", "sborg": "4721000", "knd": "30001", "optIn": true }
```

`/subscribe all`은 그 시점의 모든 항목을 구독합니다. 이전 버전에서 `all`을 구독한 사람은 `optIn`이 아닌 항목(전북·전주)의 구독자로 이관됩니다.

`6540000`은 전북특별자치도 코드입니다. 여기에 `sborg: "4641000"`(전주시)을 더해 전주시 조례만 받습니다. `query: "전주시"`는 조례명 검색이라 이름에 "전주시"가 없는 조례를 놓칩니다. 다른 지자체는 법제처 Open API 가이드(자치법규 목록 조회)의 코드표에서 `org`/`sborg`를 찾아 바꾸세요. `config.example.json`의 값은 서울시 예시입니다.

### 4. 실행

```bash
npm run once    # 한 번만 점검하고 종료 (수동 테스트용)
npm start       # 스케줄러 + 텔레그램 리스너 상시 실행
```

처음 실행하면 알림 없이 기준선만 저장됩니다. `state.json`을 삭제하거나 `{}`로 바꾸면 첫 실행으로 처리됩니다. 전체를 다시 알리는 방법은 [ARCHITECTURE.md](ARCHITECTURE.md) 2.3을 참고하세요.

## 동작 방식

1. 스케줄러가 `watchList` 항목마다 법제처 API로 조례 목록을 조회합니다.
2. 조례별 `공포일자-공포번호`를 `state.json`의 값과 비교해 신규/개정을 판별합니다.
3. 변경된 조례는 본문을 가져와 `articles_state.json`의 이전 스냅샷과 조문 단위로 비교합니다.
4. 수신자는 항목의 `chatIds`(또는 기본 수신자)와 `subscribers.json`의 구독자를 합친 목록입니다. chat별로 묶어 200ms 간격으로 보냅니다.
5. 감지한 변경과 최근 90일 안에 공포된 조례를 `recent_changes.json`에 기록하고, 감지한 변경의 조문별 전후 전문을 `change_comparisons.json`에 저장합니다(5년 보관). 웹 페이지는 Worker판에만 있습니다.
6. 상태 파일은 임시 파일에 쓴 뒤 rename하는 방식으로 저장해, 중간에 죽어도 파일이 깨지지 않습니다.

## 회의록 아카이브

전주시의회 사이트에서 회의록을 마크다운으로 저장합니다.

```bash
node scripts/scrapeMinutes.mjs 393-436                # 전주시: 회기 번호나 범위를 지정
node scripts/scrapeWanjuMinutes.mjs                   # 완주군: 제9대부터 전 회기 (국회도서관 CLIK 공개본)
```

결과는 `minutes/제13대/제432회/`처럼 위원회·차수별 파일로 저장되고, 파일 앞에 대수, 회기, 위원회, 차수, 날짜, 출처 URL을 담은 YAML 머리말이 붙습니다. 첨부 파일은 내려받지 않고 제목과 URL만 기록합니다.

> `council.jeonju.go.kr`은 해외 IP를 차단하므로 **국내 IP의 로컬 환경**에서 실행해야 합니다. Cloudflare Workers에서는 동작하지 않습니다.

회의록을 추가한 뒤에는 조례 안건 정보를 다시 뽑습니다. `/recent`의 전주 조례에 관련 회의를 붙이는 데 쓰며, 네트워크를 쓰지 않습니다.

```bash
node scripts/extractBills.mjs   # worker/src/bills.json 갱신 (잊으면 npm test가 실패합니다)
node scripts/reviewWhy.mjs      # "왜 만들어졌나·바뀌었나" 요약의 근거를 대조하고 WHY_REVIEW.md 갱신, 요약이 없는 안건 표시
```

웹의 회의록 탭 자료까지 함께 다시 만들려면 `npm run minutes:build`를 씁니다. 매주 새 회의록을 반영하는 순서는 [ARCHITECTURE.md 2.12](ARCHITECTURE.md)에 있습니다.

`/recent`에 보이는 "왜 만들어졌나·바뀌었나" 요약은 회의록을 읽고 미리 써 둔 `worker/src/why.json`입니다. 새 요약을 추가하고 검수하는 절차는 [ARCHITECTURE.md 2.7](ARCHITECTURE.md)에 있습니다.

## Cloudflare Workers 버전

`worker/`에 같은 기능을 Durable Object(SQLite) + 크론 트리거 + 텔레그램 웹훅으로 옮긴 버전이 있습니다. 설치, 시크릿 설정, 배포 방법은 [worker/README.md](worker/README.md)를 참고하세요. 배포된 Worker의 [첫 페이지(`/`)](https://jeonju-ordinance-agent.human109.workers.dev/)에서 서비스 소개와 알림 발송 원리를, `/recent` 페이지에서 최근 변경된 조례를 지역별로 확인할 수 있습니다.

## 테스트

테스트 프레임워크 없이 `axios`를 모킹하는 단독 스크립트입니다. 실행 중에 `config.json`, `state.json`, `subscribers.json`, `recent_changes.json`, `change_comparisons.json`을 잠시 덮어쓰고 끝나면 복원합니다.

```bash
npm test                 # 아래 전체 + Worker판 회귀 테스트 (Node.js 22.15 이상)
node test_diff.js        # 변경 감지/조문 diff
node test_search.js      # /search 흐름
node test_subscribe.js   # /subscribe, /unsubscribe 흐름
node --test test_reliability.js   # 기준선/재시도/중복 방지/페이지네이션
```

## 주의

- `.env`, `worker/.dev.vars`, `config.json`, `state.json`, `subscribers.json`에는 토큰과 채팅 ID가 들어 있으므로 저장소에 올리지 마세요(`.gitignore`에 등록돼 있습니다).
- 법제처 API 응답 형식이 일정하지 않아 `src/lawApi.js`는 여러 후보 키를 확인해 파싱합니다. API 오류는 로그만 남기고 빈 결과로 처리하므로 스케줄러가 죽지 않습니다.
