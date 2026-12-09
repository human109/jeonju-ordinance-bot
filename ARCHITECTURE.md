# 조례 변경 알림 봇 시스템 아키텍처 및 작동 원리 가이드 (System Architecture)

본 문서는 **'조례 변경 알림 봇 (Ordinance Watch Bot)'**의 아키텍처 설계, 핵심 비즈니스 로직, 데이터 흐름 및 예외 처리 방식 등 시스템의 전반적인 작동 원리를 상세히 기술한 문서입니다. 개발자, 시스템 운영자 및 프로젝트 관리자(PM)가 시스템의 동작 방식을 이해하고 유지보수하는 데 도움을 주기 위해 작성되었습니다.

---

## 0. 두 가지 구현체

이 문서에서 설명하는 핵심 로직(상태 기반 변경 감지, 최초 실행 방어막, 발송 제한 우회, Fail-Safe)은
저장소에 두 곳으로 이식되어 있으며 알고리즘은 동일하다. 차이는 **상태를 어디에 저장하고, 어떻게
상시 가동하는지**뿐이다.

| | **로컬 Node 봇 (`src/`)** | **Cloudflare Workers (`worker/`, 운영 중)** |
|---|---|---|
| 실행 모델 | `node-cron` + 상시 프로세스(`npm start`) | 크론 트리거(`scheduled` 핸들러) — 프로세스 상주 불필요 |
| 상태 저장 | 로컬 JSON 파일(`state.json`, `articles_state.json`, `subscribers.json`) | Durable Object(`CouncilAgent`)의 내장 SQLite |
| 텔레그램 명령 수신 | `getUpdates` 롱폴링(`telegramListener.js`) | 웹훅(`POST /telegram`, Telegram이 직접 호출) |
| 배포 URL | (사용자 서버) | `https://jeonju-ordinance-agent.human109.workers.dev` |

아래 섹션들은 원래 로컬 Node 봇 기준으로 작성되었으며, 코드 인용도 `src/`를 기준으로 한다. 각 메커니즘이
Workers 버전(`worker/src/councilAgent.js`)에서는 어떻게 구현되는지는 해당 섹션마다 **"Cloudflare
Workers 버전"** 상자로 덧붙여 두었다.

---

## 1. 시스템 개념도 및 데이터 흐름

조례 변경 알림 봇은 주기적으로 작동하는 배치 스케줄러 기반의 서비스로, 외부 시스템(법제처 API, 텔레그램 API)과 로컬 파일 데이터베이스(`state.json`) 간의 유기적인 연동을 통해 동작합니다.

```mermaid
sequenceDiagram
    autonumber
    participant S as Scheduler (cron/once)
    participant C as config.json
    participant DB as state.json
    participant API as 법제처 Open API
    participant TG as 텔레그램 API

    S->>C: 1. 감시 조건 로드 (지자체 코드, 키워드 등)
    S->>DB: 2. 이전 감시 상태 데이터 로드
    alt state.json 파일이 존재하지 않는 경우 (최초 실행)
        S->>S: 3. Initial Run Flag 활성화 (알림 비활성화)
    else state.json 파일이 존재하는 경우 (이후 실행)
        S->>S: 3. Initial Run Flag 비활성화 (알림 활성화)
    end
    
    loop 감시 대상별 순회
        S->>API: 4. 자치법규 목록 요청 (최신순 정렬)
        API->>S: 5. 최신 조례 목록 데이터 반환
        
        loop 가져온 조례 목록 개별 비교
            alt Initial Run Flag == True (최초 실행)
                S->>DB: 6. 조례 식별자 및 변경 체크값 등록 (기준선 설정)
            else Initial Run Flag == False (이후 실행)
                S->>DB: 6. 기존 기록된 값과 비교
                alt 신규 일련번호거나 변경 체크값(공포일-공포번호)이 다른 경우
                    S->>S: 7. 알림 전송 대상(Queue)에 메시지 적재 & DB 최신화
                end
            end
        end
    end
    
    S->>DB: 8. 최종 감시 상태 원자적 저장 (Atomic Save)
    
    alt 알림 발송 대상이 존재하는 경우 (최초 실행 아님)
        loop 알림 메시지 순차 발송
            S->>TG: 9. 알림 발송 요청 (HTML 파싱 모드)
            Note over S, TG: 메시지 간 200ms 딜레이 부여 (API 차단 방지)
            TG->>S: 10. 전송 결과 수신
        end
    end
```

### Cloudflare Workers 버전 시퀀스

동일한 로직을 SQLite 기반 Durable Object로 옮긴 버전. `config.json` → `worker/src/config.js`(코드에
직접 포함), `state.json` → `ordinance_state` 테이블, "state.json 존재 여부"라는 최초 실행 판정은
`meta` 테이블의 `baseline_done` 플래그로 대체된다.

```mermaid
sequenceDiagram
    autonumber
    participant CT as Cron Trigger (wrangler.jsonc)
    participant W as Worker (src/index.js)
    participant A as CouncilAgent (Durable Object)
    participant SQL as 내장 SQLite (ordinance_state, meta)
    participant API as 법제처 Open API
    participant TG as 텔레그램 API

    CT->>W: 1. scheduled 이벤트 발화 (매시 정각)
    W->>A: 2. getAgentByName(..., 'main') → monitor() 호출
    A->>SQL: 3. meta.baseline_done 조회
    alt baseline_done 없음 (최초 실행)
        A->>A: 4. Initial Run Flag 활성화 (알림 비활성화)
    else baseline_done 존재
        A->>A: 4. Initial Run Flag 비활성화 (알림 활성화)
    end

    loop 감시 대상별 순회 (config.js)
        A->>API: 5. 자치법규 목록 요청 (fetch)
        API->>A: 6. 최신 조례 목록 데이터 반환

        loop 가져온 조례 목록 개별 비교
            A->>SQL: 7. ordinance_state에서 (item_key, ordinance_id) 조회 후 비교
            alt 신규/변경 감지
                A->>A: 8. 알림 큐(Map)에 메시지 적재 & SQL UPSERT로 즉시 갱신
            end
        end
    end

    alt 최초 실행이면
        A->>SQL: 9. meta.baseline_done 기록
    else
        loop 대상 chat별 알림 순차 발송
            A->>TG: 10. 알림 발송 요청 (fetch, HTML 파싱 모드)
            Note over A, TG: 메시지 간 200ms 딜레이 (레거시와 동일)
        end
    end
    A->>SQL: 11. meta.last_run_summary 기록 (getStatus()에서 조회용)
```

가장 큰 구조적 차이는 **7~8번**이다: 로컬 버전은 전체 상태를 메모리에 로드 → 비교 → 마지막에 파일
전체를 한 번에 원자적으로 씀(2.1, 3.1 참고)이지만, Workers 버전은 조례 하나하나를 SQL
`INSERT OR REPLACE`로 즉시 반영한다. SQLite가 각 문 단위로 트랜잭션 일관성을 보장하므로 "쓰다가
중간에 죽어서 파일이 깨지는" 실패 모드 자체가 존재하지 않는다 (3.1 참고).

---

## 2. 핵심 메커니즘 상세 설명

### 2.1. 상태 기반 변경 감지 알고리즘 (State-based Diff)
단순히 전체 조례 개수의 변화만을 체크하면 삭제된 조례가 있거나 중간에 조례가 교체되었을 때 정확히 대응하기 어렵습니다. 따라서 본 봇은 **데이터의 고유 식별자(ID)와 변경 상태 키**를 조합해 정밀 비교를 수행합니다.

* **고유 식별자 (ID Key)**: 법제처 API의 `자치법규일련번호` (`ordinSeq`)를 키값으로 사용합니다. 이는 지자체 및 각 조례마다 고유하게 부여되는 고정 키입니다.
* **변경 여부 체크값 (State Value)**: 조례가 개정되면 새로운 공포일자와 공포번호가 부여됩니다. 따라서 **`공포일자(promDate) + "-" + 공포번호(promNo)`** 문자열을 조합하여 변경 여부를 판단하는 고유 체크 상태값으로 정의합니다. (예: `20260706-제10호`)
* **비교 매커니즘**:
  * 이전 상태 정보 `state[itemKey][ordinanceId]`의 값이 존재하지 않으면 **"신규 제정"**으로 간주합니다.
  * 이전 상태 정보가 존재하지만 새로 받아온 공포 정보와 일치하지 않으면 **"개정/변경"**으로 간주합니다.

---

### 2.2. 최초 실행 방어막 (Initial Run Shield / Baseline)
프로젝트가 처음 시작되거나 환경을 재설정했을 때, 법제처 API로부터 조회한 수십 개의 기존 조례가 전부 "신규 조례"로 인식되면 수많은 구형 알림이 한 번에 텔레그램으로 폭주하게 됩니다. 이를 해결하기 위해 **최초 실행 방어막**을 설계했습니다.

```javascript
const previousState = await loadState(STATE_PATH);
const isInitialRun = (previousState === null); // state.json 파일 존재 여부로 판단
```

1. **파일 검증**: `state.json` 파일이 존재하지 않는 경우 `loadState`는 `null`을 반환하고 시스템은 `isInitialRun = true` 상태가 됩니다.
2. **동작**: 이 단계에서는 API로부터 데이터를 정상적으로 긁어와 `state.json`에 상태값으로 등록하되, **텔레그램 알림 발송 로직은 강제로 생략**합니다.
3. **결과**: 현재 가동 시점의 조례 상태를 "기준선(Baseline)"으로 무음 등록하고, 2회차 가동 시점부터 실제로 제·개정되는 조례만 골라 알림을 보냅니다.

> **Cloudflare Workers 버전**: 파일 존재 여부 대신 `meta` 테이블의 `baseline_done` 키 존재 여부로
> 동일하게 판단한다(`worker/src/councilAgent.js`의 `#getMeta('baseline_done')`). 최초 실행이 끝나면
> `#setMeta('baseline_done', <ISO 타임스탬프>)`를 기록해 이후 실행부터 알림이 켜진다. 파일이 아니라
> 키-값이라는 점만 다를 뿐 "존재 여부로 최초 실행을 판정한다"는 원리 자체는 동일하다.

---

### 2.3. 전체 조례 강제 발송 원리
반대로, 현재 존재하고 있는 지자체의 조례 전체 목록을 텔레그램으로 강제 발송하여 봇의 연동 상태를 최종 확인하고 싶을 수 있습니다. 이때는 아래 구조를 이용합니다.

1. **파일 구조 조작**: `state.json` 파일은 존재하지만 내부에 실제 조례 식별 데이터가 없는 빈 객체 상태(`{}`)로 구성합니다.
2. **동작**: 파일이 존재하므로 `previousState`는 `null`이 아니며 `isInitialRun`은 `false`가 됩니다. 즉, **알림 전송 기능이 활성화**됩니다.
3. **결과**: 하지만 각 감시 대상에 등록된 조례 ID 데이터가 없으므로 API가 반환한 50개(혹은 지정 개수)의 모든 조례가 "새로 생성된 조례"로 오인되어 텔레그램으로 순차 전송됩니다.

> **Cloudflare Workers 버전**: 같은 효과를 내려면 `baseline_done` 메타 키는 그대로 둔 채
> `ordinance_state` 테이블에서 해당 `item_key`의 행만 지우면 된다(예:
> `DELETE FROM ordinance_state WHERE item_key = '전주시 전체 조례'`). `baseline_done`이 남아있어
> `isInitialRun`은 여전히 `false`이지만, 해당 항목의 이전 기록이 없으므로 다음 `monitor()` 실행 시
> 그 항목의 조례가 전부 "신규"로 오인되어 발송된다. 현재는 이를 위한 전용 admin 엔드포인트는 없고
> Durable Object의 SQLite를 직접 조작해야 한다.

---

## 3. 안정성 및 예외 처리 설계

### 3.1. 원자적 파일 쓰기 (Atomic Write)
서버 장애, 급작스러운 정전, 또는 디스크 가득 참 등으로 인해 파일 쓰기 도중 프로세스가 강제 종료되면 기존 데이터베이스 역할의 `state.json` 파일이 완전히 깨질 위험이 있습니다.
이를 방지하고자 `store.js`에서는 임시 파일 쓰기 및 이름 바꾸기(Atomic Rename) 기법을 사용합니다.

```javascript
// src/store.js
const tempPath = `${filePath}.tmp`;
await fs.writeFile(tempPath, JSON.stringify(state, null, 2), 'utf-8');
await fs.rename(tempPath, filePath); // 파일 시스템 수준에서 원자적으로 덮어씀
```
* 새 데이터를 임시 파일(`state.json.tmp`)에 완전히 작성한 후에만 기존 파일(`state.json`)로 파일명을 변경(Rename)합니다. OS 레벨에서 덮어쓰기 처리가 한 번에(Atomic) 수행되므로 데이터 오염 확률을 최소화합니다.

> **Cloudflare Workers 버전**: 이 임시파일+rename 패턴 자체가 필요 없다. Durable Object의 내장
> SQLite는 각 SQL 문(`INSERT OR REPLACE ...`)이 그 자체로 트랜잭션 단위이며, Durable Object는
> 항상 단일 인스턴스로만 실행되어 동시 쓰기 경합도 없다. `worker/src/councilAgent.js`의 `monitor()`는
> 조례를 하나씩 비교하면서 바로 그 자리에서 `this.sql\`INSERT OR REPLACE INTO ordinance_state ...\``를
> 실행한다 — "다 모아서 마지막에 한 번에 저장"이 아니라 "감지 즉시 반영"이라 중간에 워커가
> 재시작되어도 이미 처리된 항목까지는 유실 없이 남는다(로컬 버전은 프로세스가 중간에 죽으면 그 실행
> 전체의 변경사항이 저장되지 않고 다음 실행에서 다시 감지된다는 차이가 있다).

### 3.2. 텔레그램 발송 제한 우회 (Rate Limiting 방지)
텔레그램 API는 단기간에 지나치게 많은 메시지를 보낼 경우 임시 서비스 제한(HTTP 429 Too Many Requests) 조치를 취합니다.
* **대응책**: `telegram.js`의 `sendTelegramMessagesSequentially` 함수를 통해 전송 리스트에 쌓인 알림들을 루프 돌며 보내되, 각 발송 사이에 **`sleep(200)`**을 강제 부여하여 초당 최대 5건 이상 발송되지 않도록 차단 속도를 조절합니다.

> **Cloudflare Workers 버전**: `worker/src/telegram.js`에 axios 대신 `fetch` 기반으로 그대로
> 이식했으며, `sendTelegramMessagesSequentially`와 `sleep(200)` 로직은 동일하다. Workers 런타임의
> `fetch`도 Node의 `fetch`와 동일한 시맨틱이라 이식에 별도 조정이 필요 없었다.

### 3.3. 무중단 가동을 위한 오류 차단 (Fail-Safe)
네트워크 불안정으로 인해 법제처 API 서버가 죽거나 타임아웃이 발생해도 감시 스케줄러 자체는 죽지 않고 다음 주기에 정상 구동되어야 합니다.
* **대응책**: `fetchOrdinanceList` 함수 내에 전체 `try-catch` 및 15초 통신 타임아웃을 적용해 두었습니다. 외부 통신이 터지거나 응답 구조가 이상할 경우 에러 로그만 콘솔에 조용히 남긴 뒤 **빈 배열(`[]`)**을 리턴하여, 메인 스케줄러가 에러로 터지는 현상(Crash)을 방지합니다.

> **Cloudflare Workers 버전**: `worker/src/lawApi.js`도 동일한 try-catch + 빈 배열 반환 패턴을
> 유지하며, 타임아웃은 axios의 `timeout` 옵션 대신 `AbortSignal.timeout(...)`으로 구현했다. 또한
> Worker 자체가 죽더라도(예외가 새어나가더라도) `handleTelegramUpdate()`는 최상위 try-catch로 감싸져
> 있어 웹훅 호출자(Telegram)에게는 항상 HTTP 200을 반환한다 — 그렇지 않으면 Telegram이 웹훅을
> 실패로 간주해 재시도를 반복하거나 웹훅을 비활성화할 수 있기 때문이다(로컬 롱폴링 버전에는 이런
> "응답을 반드시 성공으로 돌려줘야 한다"는 제약 자체가 없었다).

### 3.4. 명령어 수신: 롱폴링 vs 웹훅

`/search`, `/subscribe`, `/member` 같은 텔레그램 명령어를 실시간으로 받는 방식도 두 버전이 다르다.

* **로컬 Node 봇** (`src/telegramListener.js`): 상시 실행되는 프로세스 안에서 `getUpdates` 장기폴링
  루프를 계속 돌며 새 메시지를 직접 당겨온다. 이미 처리한 업데이트의 `offset`을 `.last_update_id`
  파일에 저장해 두어, 재시작해도 같은 메시지를 중복 처리하지 않는다. 이 방식은 **프로세스가 항상
  떠 있어야만** 동작한다.
* **Cloudflare Workers 버전** (`worker/src/index.js` `POST /telegram`): 반대로 Telegram이 직접
  Worker의 URL로 웹훅 요청을 보낸다(`/admin/set-webhook`으로 1회 등록). Worker는 요청이 올 때만
  깨어나 처리하므로 상주 프로세스나 폴링 루프, `.last_update_id` 같은 오프셋 관리 자체가 필요 없다.
  대신 아무나 그 URL을 호출해 가짜 업데이트를 주입할 수 없도록 Telegram이 `setWebhook` 등록 시 받은
  `secret_token`을 `x-telegram-bot-api-secret-token` 헤더로 매 요청마다 실어 보내고, Worker는 이
  값을 `env.TELEGRAM_WEBHOOK_SECRET`과 대조해 일치하지 않으면 403으로 거부한다.
* 두 리스너 모두 처리하는 명령어 파싱 로직(정규식, `/search`·`/subscribe`·`/unsubscribe`·`/member`
  라우팅)은 동일한 코드를 그대로 옮겨 쓰고 있다 — 차이는 **메시지를 어떻게 넘겨받느냐**뿐이다.

---

## 4. 시나리오별 동작 검증 데이터 예시

이해를 돕기 위해, 각 실행 환경에서의 상태 변화 예시를 테이블로 나타냅니다.

| 시나리오         | `state.json` 상태               | 실행 모드 | 감지되는 액션                 | 텔레그램 발송 여부 | 결과 상태                           |
| :----------- | :---------------------------- | :---- | :---------------------- | :--------: | :------------------------------ |
| **최초 구동**    | 존재하지 않음 (null)                | 일반/일회 | 기준선 저장 (Initial Shield) |   ❌ 미발송    | 모든 조회 조례 ID가 기록됨                |
| **변경 없음**    | 조례 목록 데이터 기록됨                 | 일반/일회 | 변경 없음 판정                |   ❌ 미발송    | 유지                              |
| **신규 조례 등록** | 조례 목록 데이터 기록됨                 | 일반/일회 | 신규 일련번호(예: `1009`) 감지   |    ⭕ 발송    | `1009` 데이터가 상태에 추가됨             |
| **조례 개정**    | 조례 `1001` 상태: `20260706-제10호` | 일반/일회 | 공포번호 변경(`제10-1호`) 감지    |    ⭕ 발송    | `1001` 값이 `20260706-제10-1호`로 갱신 |
| **강제 전체 발송** | `{"전주시 전체 조례": {}}`           | 일회성   | 전체 데이터 신규로 인식           |    ⭕ 발송    | 모든 조회 조례 ID가 기록됨                |
