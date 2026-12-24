// 로컬판과 Worker판에 똑같이 적용하는 알림 안정성 회귀 시나리오.
import assert from 'node:assert/strict';

const ITEM = { name: '항목', org: '1' };

export function defineReliabilityTests(h) {
  const { test, world } = h;
  const ord = world.ordinance;
  const many = (count, prefix = '') => Array.from({ length: count }, (_, i) => ord({
    serial: `${prefix}${1000 + i}`, title: `조례 ${prefix}${i}`, date: String(20251231 - i), no: String(5000 - i),
  }));
  const chats = () => world.sent.map((m) => String(m.chat_id)).sort();

  // --- a. 항목별 기준선 ---
  test('조회 실패는 기준선 완료로 처리하지 않고, 복구 후 무음으로 기준선을 잡는다', async () => {
    h.setWatchList([ITEM]);
    await h.run(); // world.list['1'] 없음 → API 오류 응답
    world.list['1'] = [ord({ serial: '1' }), ord({ serial: '2' })];
    await h.run();
    assert.equal(world.sent.length, 0);
    world.list['1'].unshift(ord({ serial: '3', date: '20260201' }));
    await h.run();
    assert.equal(world.sent.length, 1);
  });

  test('한 항목의 조회 실패가 다른 항목의 기준선에 영향을 주지 않는다', async () => {
    h.setWatchList([ITEM, { name: '실패항목', org: '2' }]);
    world.list['1'] = [ord({ serial: '1' })];
    await h.run();
    world.list['2'] = [ord({ serial: '20' })];
    await h.run();
    assert.equal(world.sent.length, 0);
  });

  test('결과 0건은 정상 기준선이며 이후 첫 조례를 알린다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: '1' })];
    await h.run();
    assert.equal(world.sent.length, 1);
    assert.match(world.sent[0].text, /신규 제정/);
  });

  test('운영 중 추가한 감시 항목의 기존 조례는 알리지 않는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '1' })];
    await h.run();
    h.setWatchList([ITEM, { name: '추가항목', org: '2' }]);
    world.list['2'] = [ord({ serial: '20' }), ord({ serial: '21' })];
    await h.run();
    assert.equal(world.sent.length, 0);
    world.list['2'].unshift(ord({ serial: '22' }));
    await h.run();
    assert.equal(world.sent.length, 1);
  });

  test('같은 이름으로 검색 조건을 바꿔도 새로 잡힌 기존 조례를 알리지 않는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '1' })];
    await h.run();
    h.setWatchList([{ ...ITEM, org: '2' }]);
    world.list['2'] = [ord({ serial: '1' }), ord({ serial: '20' })];
    await h.run();
    assert.equal(world.sent.length, 0);
  });

  // --- b. 발송 보장 ---
  test('발송 실패 시 상태를 확정하지 않고, 다음 실행에서 실패한 수신자에게만 재시도한다', async () => {
    h.setWatchList([ITEM]);
    h.setRecipients(['chat_a', 'chat_b']);
    world.list['1'] = [ord({ serial: '1', no: '1' })];
    world.articles['1'] = '기한은 2025년까지로 한다.';
    await h.run();
    world.list['1'] = [ord({ serial: '1', no: '2', date: '20260202' })];
    world.articles['1'] = '기한은 2030년까지로 한다.';
    world.failChats.add('chat_b');
    await h.run();
    assert.deepEqual(chats(), ['chat_a']);
    assert.equal(world.attempts.length, 2, '한 실행에서 같은 수신자에게 한 번만 시도');
    assert.equal(await h.savedPromKey('항목', '1'), '20260101-1');

    world.failChats.clear();
    await h.run();
    assert.deepEqual(chats(), ['chat_a', 'chat_b']);
    assert.match(world.sent[1].text, /변경된 조문/);
    assert.equal(await h.savedPromKey('항목', '1'), '20260202-2');
    await h.run();
    assert.equal(world.sent.length, 2);
  });

  test('여러 감시 항목에 걸린 같은 조례는 수신자당 한 번만 보낸다', async () => {
    h.setWatchList([ITEM, { name: '항목2', org: '2' }]);
    world.list['1'] = [];
    world.list['2'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: '1' })];
    world.list['2'] = [ord({ serial: '1' })];
    await h.run();
    await h.run();
    assert.equal(world.sent.length, 1);
    assert.equal(await h.savedPromKey('항목2', '1'), '20260101-1');
  });

  test('한 항목이 늦게 조회돼도 이미 받은 수신자에게 다시 보내지 않는다', async () => {
    h.setWatchList([ITEM, { name: '항목2', org: '2' }]);
    world.list['1'] = [];
    world.list['2'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: '1' })];
    delete world.list['2'];
    await h.run();
    world.list['2'] = [ord({ serial: '1' })];
    await h.run();
    assert.equal(world.sent.length, 1);
  });

  test('동시에 두 번 실행해도 중복 발송하지 않는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: '1' })];
    await Promise.all([h.run(), h.run()]);
    assert.equal(world.sent.length, 1);
  });

  test('일련번호가 바뀌어도 같은 공포 건은 이미 받은 수신자에게 다시 보내지 않는다', async () => {
    h.setWatchList([ITEM]);
    h.setRecipients(['chat_a', 'chat_b']);
    world.list['1'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: '1', title: '같은 조례' })];
    world.failChats.add('chat_b');
    await h.run();
    world.list['1'] = [ord({ serial: '2', title: '같은 조례' })];
    world.failChats.clear();
    await h.run();
    assert.deepEqual(chats(), ['chat_a', 'chat_b']);
  });

  test('이름과 공포번호가 같아도 공포일자가 다르면 각각 알린다', async () => {
    h.setWatchList([ITEM, { name: '항목2', org: '2' }]);
    world.list['1'] = [];
    world.list['2'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: '1', title: '같은 조례', date: '20260101' })];
    world.list['2'] = [ord({ serial: '2', title: '같은 조례', date: '20260102' })];
    await h.run();
    assert.equal(world.sent.length, 2);
  });

  test('텔레그램 토큰이 없어 보내지 못한 알림은 완료로 처리하지 않는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: '1' })];
    h.setEnv('TELEGRAM_BOT_TOKEN', '');
    await h.run();
    assert.equal(await h.savedPromKey('항목', '1'), undefined);
    h.setEnv('TELEGRAM_BOT_TOKEN', 'test_token');
    await h.run();
    assert.equal(world.sent.length, 1);
  });

  test('조회 상한(LIST_MAX_PAGES)에 걸리면 기준선을 완료하지 않는다', async () => {
    h.setWatchList([ITEM]);
    h.setEnv('LIST_MAX_PAGES', '2');
    world.list['1'] = many(250);
    await h.run();
    assert.equal(await h.savedPromKey('항목', '1000'), undefined);
    h.setEnv('LIST_MAX_PAGES', '3');
    await h.run();
    assert.ok(await h.savedPromKey('항목', '1249'));
    assert.equal(world.sent.length, 0);
  });

  // --- c. 전체 페이지 + 기준선 조문 ---
  test('기준선은 전체 페이지를 조회하고, 뒤 페이지 조례의 개정을 개정으로 표시한다', async () => {
    h.setWatchList([ITEM]);
    const all = many(250);
    world.list['1'] = all;
    await h.run();
    assert.equal(await h.savedPromKey('항목', '1249'), '20250982-4751');
    const revised = ord({ serial: '1249', title: '조례 249', date: '20260301', no: '9999' });
    world.list['1'] = [revised, ...all.slice(0, 249)];
    await h.run();
    assert.equal(world.sent.length, 1);
    assert.match(world.sent[0].text, /✏️ 개정/);
  });

  test('중간 페이지가 실패하면 기준선을 완료하지 않는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = many(150);
    world.failListPages.add('1:2');
    await h.run();
    world.failListPages.clear();
    await h.run();
    assert.equal(world.sent.length, 0);
    assert.ok(await h.savedPromKey('항목', '1149'));
  });

  test('뒤 페이지 조회가 실패해도 첫 페이지의 변경은 알린다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = many(150);
    await h.run();
    world.list['1'] = [ord({ serial: 'new', date: '20260301' }), ...world.list['1']];
    world.failListPages.add('1:2');
    await h.run();
    assert.equal(world.sent.length, 1);
  });

  test('페이지 번호가 무시되어 같은 결과만 반복되면 기준선을 완료하지 않는다', async () => {
    h.setWatchList([ITEM]);
    const all = many(150);
    const repeated = [...all.slice(0, 100), ...all.slice(0, 50)];
    world.list['1'] = repeated;
    await h.run();
    assert.equal(await h.savedPromKey('항목', '1000'), undefined);
  });

  test('기준선에 조문을 저장해 첫 개정부터 조문 비교를 보여준다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '1', no: '1' })];
    world.articles['1'] = '대상은 만 18세로 한다.';
    await h.run();
    assert.equal((await h.savedSnapshot('1'))['3'].content, '대상은 만 18세로 한다.');
    world.list['1'] = [ord({ serial: '1', no: '2', date: '20260202' })];
    world.articles['1'] = '대상은 만 19세로 한다.';
    await h.run();
    assert.match(world.sent[0].text, /변경된 조문 \(1건\)/);
  });

  test('조문 저장은 실행당 상한을 지키고 여러 실행에 나눠 모두 채운다', async () => {
    h.setWatchList([ITEM]);
    h.setEnv('ARTICLE_BACKFILL_LIMIT', '2');
    world.list['1'] = many(5);
    for (const o of world.list['1']) world.articles[o.자치법규일련번호] = '본문';
    await h.run();
    assert.equal(world.detailCalls.length, 2);
    await h.run();
    await h.run();
    assert.equal(new Set(world.detailCalls).size, 5);
    await h.run();
    assert.equal(world.detailCalls.length, 5);
  });

  // --- 기존 운영 상태 이어받기 ---
  test('첫 페이지만 기록된 기존 상태에서 전체 조회로 바뀌어도 옛 조례를 쏟아내지 않는다', async () => {
    const all = many(250);
    h.setWatchList([ITEM]);
    await h.seedLegacyState({ 항목: Object.fromEntries(all.slice(0, 50).map((o) => [o.자치법규일련번호, `${o.공포일자}-${o.공포번호}`])) });
    world.list['1'] = [ord({ serial: 'new', date: '20260301', no: '7' }), ...all];
    await h.run();
    assert.equal(world.sent.length, 1, '업그레이드 사이에 생긴 새 조례만 알림');
    assert.match(world.sent[0].text, /조례 new/);
    await h.run();
    assert.equal(world.sent.length, 1);
  });

  // --- d. 일련번호가 바뀌는 개정 ---
  test('일련번호와 조례명이 바뀌어도 자치법규ID가 같으면 개정으로 보고 조문을 비교한다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '1', title: '옛 이름', no: '1', ordinId: 'L1' })];
    world.articles['1'] = '대상은 만 18세로 한다.';
    await h.run();
    world.list['1'] = [ord({ serial: '9', title: '새 이름', no: '2', date: '20260202', ordinId: 'L1' })];
    world.articles['9'] = '대상은 만 19세로 한다.';
    await h.run();
    assert.equal(world.sent.length, 1);
    assert.match(world.sent[0].text, /✏️ 개정/);
    assert.match(world.sent[0].text, /변경된 조문/);
  });

  test('자치법규ID가 없으면 기관+조례명(공백 무시)으로 개정을 이어 붙인다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '1', title: '전주시 청년 조례', no: '1' })];
    await h.run();
    world.list['1'] = [ord({ serial: '9', title: '전주시  청년조례', no: '2', date: '20260202' })];
    await h.run();
    assert.match(world.sent[0].text, /✏️ 개정/);
  });

  test('이름이 같아도 자치법규ID가 다르면 신규로 본다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '1', title: '같은 이름', no: '1', ordinId: 'L1' })];
    await h.run();
    world.list['1'] = [ord({ serial: '9', title: '같은 이름', no: '2', date: '20260202', ordinId: 'L2' })];
    await h.run();
    assert.match(world.sent[0].text, /신규 제정/);
  });

  test('이미 아는 조례의 더 오래된 연혁이 새로 보이면 알리지 않는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '9', title: '조례', no: '9', date: '20260202' })];
    await h.run();
    world.list['1'].push(ord({ serial: '1', title: '조례', no: '1', date: '20200101' }));
    await h.run();
    assert.equal(world.sent.length, 0);
  });

  test('이전 기록이 없어도 제개정구분이 개정이면 신규로 표시하지 않는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: '1', revision: '일부개정' })];
    await h.run();
    assert.match(world.sent[0].text, /✏️ 개정/);
  });
}
