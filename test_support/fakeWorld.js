// 법제처 목록/본문 API와 텔레그램을 흉내 내는 가짜 외부 세계 (네트워크 없음).
export function createFakeWorld() {
  // 발송 간격(200ms)은 실제로 기다리지 않는다. 다른 타이머는 그대로 둔다.
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms === 200) world.onSpacing?.();
    return realSetTimeout(fn, ms === 200 ? 0 : ms, ...args);
  };

  const world = {
    reset() {
      world.list = {};              // org 또는 `${org}/${sborg|query}` -> 원시 조례 배열 (최신순)
      world.articles = {};          // 일련번호 -> 제3조 내용 또는 { 조문번호: 내용 }
      world.failDetails = new Set(); // 본문 조회가 실패하는 일련번호
      world.failListPages = new Set(); // `${org}:${page}`
      world.failChats = new Set();
      world.blockedChats = new Set();  // 봇을 차단한 수신자 (HTTP 403)
      world.sent = [];              // 성공한 발송 { chat_id, text }
      world.attempts = [];          // 실패를 포함한 모든 발송 시도
      world.listCalls = [];
      world.detailCalls = [];
      world.unreadableReplies = false; // 텔레그램이 메시지를 받고 HTTP 200을 줬지만 응답 본문을 읽지 못한다
      world.onSend = null;
      world.onSpacing = null;       // 발송 간격 대기를 시작할 때 부른다 (예외를 던지면 그때 실행이 끊긴 것과 같다)
      world.chats = {};             // chat_id -> 텔레그램이 응답에 담아 주는 실제 채팅 { id, type, username }
      world.onList = null;          // 목록 응답을 통째로 바꿀 때 쓴다 (예외를 던질 수도 있다)
    },
    /** 지금까지의 외부 요청 수 (목록 + 본문 + 텔레그램, 실패 포함) */
    requests() { return world.listCalls.length + world.detailCalls.length + world.attempts.length; },
    ordinance({ serial, title = `조례 ${serial}`, date = '20260101', no = '1', org = '전주시', ordinId, revision }) {
      return {
        자치법규일련번호: serial, 자치법규명: title, 공포일자: date, 공포번호: no,
        지자체기관명: org, 자치법규종류: '조례',
        ...(ordinId ? { 자치법규ID: ordinId } : {}),
        ...(revision ? { 제개정구분명: revision } : {}),
      };
    },
    handleLawApi(url, params) {
      if (url.includes('lawService.do')) {
        world.detailCalls.push(String(params.MST));
        if (world.failDetails.has(String(params.MST))) throw new Error('mock detail failure');
        const saved = world.articles[params.MST] ?? {};
        const 조 = Object.entries(typeof saved === 'string' ? { 3: saved } : saved)
          .map(([no, content]) => ({ 조문여부: 'Y', 조문번호: no, 조제목: '(대상)', 조내용: content }));
        return { LawService: { 조문: { 조 } } };
      }
      const page = Number(params.page);
      const size = Number(params.display);
      world.listCalls.push({ org: params.org, sborg: params.sborg, query: params.query, page, size });
      if (world.onList) return world.onList(params);
      if (world.failListPages.has(`${params.org}:${page}`)) throw new Error('mock network failure');
      const all = world.list[`${params.org}/${params.sborg ?? params.query}`] ?? world.list[params.org];
      if (all === undefined) return { result: '사용자 정보 검증에 실패하였습니다.', msg: 'mock' };
      return {
        OrdinSearch: {
          resultCode: '00', totalCnt: String(all.length), page: String(page),
          ...(all.length ? { law: all.slice((page - 1) * size, page * size) } : {}),
        },
      };
    },
    handleTelegram(body) {
      world.attempts.push(body);
      world.onSend?.(body);
      if (world.blockedChats.has(String(body.chat_id))) throw Object.assign(new Error('mock blocked'), { status: 403 });
      if (world.failChats.has(String(body.chat_id))) throw new Error('mock telegram failure');
      world.sent.push(body);
      if (world.unreadableReplies) return '';
      const chat = world.chats[body.chat_id];
      return { ok: true, ...(chat ? { result: { chat } } : {}) };
    },
  };
  world.reset();
  return world;
}
