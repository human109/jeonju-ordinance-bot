// 법제처 목록/본문 API와 텔레그램을 흉내 내는 가짜 외부 세계 (네트워크 없음).
export function createFakeWorld() {
  const world = {
    reset() {
      world.list = {};              // org -> 원시 조례 배열 (최신순)
      world.articles = {};          // 일련번호 -> 조문 내용
      world.failListPages = new Set(); // `${org}:${page}`
      world.failChats = new Set();
      world.sent = [];              // 성공한 발송 { chat_id, text }
      world.attempts = [];          // 실패를 포함한 모든 발송 시도
      world.listCalls = [];
      world.detailCalls = [];
      world.onSend = null;
    },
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
        const content = world.articles[params.MST];
        const 조 = content === undefined ? [] : [{ 조문여부: 'Y', 조문번호: '3', 조제목: '(대상)', 조내용: content }];
        return { LawService: { 조문: { 조 } } };
      }
      const page = Number(params.page);
      const size = Number(params.display);
      world.listCalls.push({ org: params.org, page, size });
      if (world.failListPages.has(`${params.org}:${page}`)) throw new Error('mock network failure');
      const all = world.list[params.org];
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
      if (world.failChats.has(String(body.chat_id))) throw new Error('mock telegram failure');
      world.sent.push(body);
      return { ok: true };
    },
  };
  world.reset();
  return world;
}
