// 로컬판과 Worker판에 똑같이 적용하는 알림 안정성 회귀 시나리오.
import assert from 'node:assert/strict';
import { formatArticleChangesSummary } from '../src/format.js';

/** 한국 시간 기준 n일 전 날짜 (YYYYMMDD) */
export const daysAgo = (n) => new Date(Date.now() + 9 * 3600000 - n * 86400000).toISOString().slice(0, 10).replaceAll('-', '');

const ITEM = { name: '항목', org: '1' };

export function defineReliabilityTests(h) {
  const { test, world } = h;
  const ord = world.ordinance;
  const many = (count, prefix = '') => Array.from({ length: count }, (_, i) => ord({
    serial: `${prefix}${1000 + i}`, title: `조례 ${prefix}${i}`, date: String(20251231 - i), no: String(5000 - i),
  }));
  const chats = () => world.sent.map((m) => String(m.chat_id)).sort();

  // --- 검색용 제목 ---
  test('제목 없이 저장된 기록은 순환 점검에서 알림 없이 채우고, 채운 뒤에는 다시 쓰지 않는다', async () => {
    h.setWatchList([{ ...ITEM, orgName: '전주시' }]);
    world.list['1'] = [...many(150), ord({ serial: 'other', title: '군산시 조례', org: '군산시', date: '20200101' })];
    await h.run();
    assert.deepEqual(await h.savedTitle('항목', '1149'), { title: '조례 149', promDate: '20251082' });
    await h.clearTitles();
    await h.run();
    for (const [serial, title] of [['1000', '조례 0'], ['1149', '조례 149']]) assert.equal((await h.savedTitle('항목', serial)).title, title);
    assert.equal((await h.savedTitle('항목', 'other')).title, '', '범위 밖 조례는 제목만을 위해 다시 쓰지 않는다');
    assert.equal(world.attempts.length, 0);
    const writes = await h.countRecordWrites(() => h.run());
    assert.equal(writes, 0);
  });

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

  test('알림 제목은 법제처 구분에 맞춰 전부개정과 폐지를 구별하고, 폐지를 신규나 개정이라고 하지 않는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '1' }), ord({ serial: '2' })];
    await h.run();
    world.list['1'] = [
      ord({ serial: '1', no: '9', revision: '전부개정' }), ord({ serial: '2', no: '9', revision: '폐지' }), ord({ serial: '3', revision: '폐지' }),
      ord({ serial: '4', revision: '제정' }), ord({ serial: '5', revision: '일부개정' }),
    ];
    await h.run();
    const labels = Object.fromEntries(world.sent.map(({ text }) => [/조례명<\/b>: (.*)/.exec(text)[1], /<b>\[(.*?)\]/.exec(text)[1]]));
    assert.deepEqual(labels, { '조례 1': '✏️ 전부개정', '조례 2': '🗑️ 폐지', '조례 3': '🗑️ 폐지', '조례 4': '🆕 신규 제정', '조례 5': '✏️ 개정' });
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

  test('조회 상한(LIST_MAX_PAGES)에 걸리면 기준선을 완료하지 않고 다음 실행에서 이어받는다', async () => {
    h.setWatchList([ITEM]);
    h.setEnv('LIST_MAX_PAGES', '2');
    world.list['1'] = many(250);
    assert.deepEqual((await h.run()).baselined, []);
    assert.deepEqual((await h.run()).baselined, ['항목']);
    assert.deepEqual(world.listCalls.map((c) => c.page), [1, 2, 1, 3]);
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
    const summary = await h.run();
    assert.deepEqual(summary.baselined, []);
    assert.deepEqual(summary.failedItems, ['항목']);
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

  // --- e. 외부 요청 예산 ---
  const FOUR = ['1', '2', '3', '4'].map((org) => ({ name: `항목${org}`, org }));
  const runCounted = async () => {
    const before = world.requests();
    const summary = await h.run();
    const used = world.requests() - before;
    assert.equal(summary.requests.used, used, '집계한 요청 수가 실제와 같아야 한다');
    return { summary, used };
  };

  test('예산: 큰 항목 4개의 기준선을 한도 안에서 나눠 수집하고 알림은 보내지 않는다', async () => {
    h.setWatchList(FOUR);
    h.setEnv('MAX_EXTERNAL_REQUESTS', '20');
    h.setEnv('LIST_MAX_PAGES', '6');
    h.setEnv('ARTICLE_BACKFILL_LIMIT', '3');
    for (const { org } of FOUR) world.list[org] = many(1050, `${org}-`);
    const done = [];
    for (let i = 0; i < 6; i++) {
      const { summary, used } = await runCounted();
      assert.ok(used <= 20, `${used}건`);
      done.push(...summary.baselined);
    }
    assert.deepEqual(done.sort(), FOUR.map((item) => item.name));
    assert.equal(world.sent.length, 0);
    assert.ok(await h.savedPromKey('항목4', '4-2049'));
    assert.ok(world.detailCalls.length > 0, '목록 수집 중에도 조문 저장 몫이 남아야 한다');
  });

  test('예산: 남은 요청은 항목마다 고르게 나눠 쓴다', async () => {
    h.setWatchList(FOUR);
    h.setEnv('MAX_EXTERNAL_REQUESTS', '15');
    h.setEnv('LIST_MAX_PAGES', '200');
    h.setEnv('ARTICLE_BACKFILL_LIMIT', '0');
    for (const { org } of FOUR) world.list[org] = many(2000, `${org}-`);
    await runCounted();
    const pages = FOUR.map(({ org }) => world.listCalls.filter((c) => c.org === org).length);
    assert.ok(Math.max(...pages) - Math.min(...pages) <= 1, pages.join());
  });

  test('예산: 감시 항목이 한도보다 많아도 돌아가며 모두 점검한다', async () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ name: `항목${i}`, org: `o${i}` }));
    h.setWatchList(items);
    h.setEnv('MAX_EXTERNAL_REQUESTS', '10');
    for (const { org } of items) world.list[org] = [ord({ serial: org })];
    for (let i = 0; i < 3; i++) assert.ok((await runCounted()).used <= 10);
    assert.equal(new Set(world.listCalls.map((c) => c.org)).size, 12);
  });

  test('예산: 조문 저장도 항목마다 고르게 나눈다', async () => {
    h.setWatchList(FOUR);
    h.setEnv('ARTICLE_BACKFILL_LIMIT', '4');
    for (const { org } of FOUR) world.list[org] = many(20, `${org}-`);
    await h.run();
    assert.deepEqual(world.detailCalls.map((id) => id[0]).sort(), ['1', '2', '3', '4']);
  });

  test('예산: 수신자가 한도보다 많으면 나눠 보내고 모두 한 번씩 받는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [];
    await h.run();
    h.setEnv('MAX_EXTERNAL_REQUESTS', '8');
    h.setRecipients(Array.from({ length: 12 }, (_, i) => `c${i}`));
    world.list['1'] = [ord({ serial: '1' })];
    for (let i = 0; i < 4; i++) assert.ok((await runCounted()).used <= 8);
    assert.equal(world.sent.length, 12);
    assert.equal(new Set(chats()).size, 12);
    assert.equal(await h.savedPromKey('항목', '1'), '20260101-1');
  });

  test('예산: 최신 변경 알림을 기준선 수집보다 먼저 보낸다', async () => {
    h.setWatchList([ITEM, { name: '큰항목', org: '2' }]);
    world.list['1'] = [];
    delete world.list['2'];
    await h.run();
    h.setEnv('MAX_EXTERNAL_REQUESTS', '8');
    world.list['1'] = [ord({ serial: '1' })];
    world.list['2'] = many(3000, 'b');
    let pagesAtSend;
    world.onSend = () => { pagesAtSend ??= world.listCalls.map((c) => c.page).filter((p) => p > 1).length; };
    assert.ok((await runCounted()).used <= 8);
    assert.equal(world.sent.length, 1);
    assert.equal(pagesAtSend, 0);
  });

  test('예산: 뒤 페이지에서 찾은 변경의 발송이 실패하면 다음 실행에서 바로 재시도한다', async () => {
    h.setWatchList([ITEM]);
    const all = many(650);
    world.list['1'] = all;
    h.setEnv('LIST_MAX_PAGES', '3');
    for (let i = 0; i < 4; i++) await h.run();
    // 뒤늦게 등록된 옛 날짜 조례 (4번째 페이지)
    world.list['1'] = [...all.slice(0, 350), ord({ serial: 'late', date: '20250000' }), ...all.slice(350)];
    world.failChats.add('chat_a');
    for (let i = 0; i < 3 && world.attempts.length === 0; i++) await h.run();
    assert.equal(world.attempts.length, 1);
    world.failChats.clear();
    await h.run();
    assert.equal(world.sent.length, 1);
    for (let i = 0; i < 4; i++) await h.run();
    assert.equal(world.sent.length, 1);
  });

  test('예산: 실패가 이어지는 수신자는 그 실행에서 더 시도하지 않고 다른 수신자는 계속 받는다', async () => {
    h.setWatchList([ITEM]);
    h.setRecipients(['bad', 'good']);
    world.list['1'] = [];
    await h.run();
    world.list['1'] = many(5);
    world.failChats.add('bad');
    await h.run();
    assert.equal(world.attempts.filter((m) => m.chat_id === 'bad').length, 2);
    assert.equal(world.sent.length, 5);
  });

  test('봇을 차단한 수신자(403)는 재시도하지 않고 상태를 확정한다', async () => {
    h.setWatchList([ITEM]);
    h.setRecipients(['gone', 'chat_a']);
    world.list['1'] = [];
    await h.run();
    world.list['1'] = many(3);
    world.blockedChats.add('gone');
    await h.run();
    await h.run();
    assert.equal(world.attempts.filter((m) => m.chat_id === 'gone').length, 1);
    assert.equal(world.sent.length, 3);
    assert.ok(await h.savedPromKey('항목', '1000'));
  });

  // --- 대량 변경과 중복 발송 (2026-12-25 09시·10시 중복 신고) ---
  const sentKeys = () => world.sent.map((m) => `${m.chat_id}|${/<b>조례명<\/b>: (.*)/.exec(m.text)[1]}`);

  test('대량 변경: 한도 때문에 여러 실행에 나눠 보내도 수신자마다 변경당 정확히 한 번 받는다', async () => {
    h.setWatchList([ITEM, { name: '항목2', org: '2' }]);
    h.setRecipients(['chat_a', 'chat_b', 'chat_c']);
    world.list['1'] = [];
    world.list['2'] = [];
    await h.run();
    h.setEnv('MAX_EXTERNAL_REQUESTS', '13'); // 한 변경의 수신자 일부만 받고 끊기는 실행이 생긴다
    world.list['1'] = many(30);
    world.list['2'] = world.list['1'].slice(0, 10);
    let partial = 0;
    for (let i = 0; i < 30; i++) {
      const summary = await h.run();
      if (summary.alertsDeferred % 3 !== 0) partial++;
    }
    assert.ok(partial > 0, '일부 수신자만 남은 실행이 있어야 한다');
    assert.equal(world.sent.length, 90);
    assert.equal(new Set(sentKeys()).size, 90);
  });

  test('항목 간 중복: 겹친 두 항목이 번갈아 조회에 실패해 서로 다른 실행에서 처리돼도 한 번만 보낸다', async () => {
    h.setWatchList([ITEM, { name: '항목2', org: '2' }]);
    h.setRecipients(['chat_a', 'chat_b']);
    world.list['1'] = [];
    world.list['2'] = [];
    await h.run();
    h.setEnv('MAX_EXTERNAL_REQUESTS', '13');
    world.list['1'] = many(20);
    world.list['2'] = world.list['1'].slice(0, 12);
    for (let i = 0; i < 30; i++) {
      world.failListPages = new Set(i < 20 ? [`${(i % 2) + 1}:1`] : []);
      await h.run();
    }
    assert.equal(world.sent.length, 40);
    assert.equal(new Set(sentKeys()).size, 40);
    // 다른 항목이 이미 보낸 변경도 각 항목에서 확정돼 대기열에 남지 않는다.
    assert.ok(await h.savedPromKey('항목', '1000'));
    assert.ok(await h.savedPromKey('항목2', '1000'));
  });

  // 두 항목의 조회 결과가 같은 조례(같은 일련번호)를 다르게 적어, 조례 식별자가 항목마다 달라지는 경우.
  const IDENTITY_VARIANTS = {
    '자치법규ID 있음': { ordinId: 'L1' },
    '자치법규ID 없음': {},
    '기관명 표기 다름': { org: '전북특별자치도 전주시' },
    '기관명 없음': { org: '' },
  };
  for (const [first, a] of Object.entries(IDENTITY_VARIANTS)) {
    for (const [second, b] of Object.entries(IDENTITY_VARIANTS)) {
      if (a === b) continue;
      test(`항목 간 식별자 불일치: ${first} → ${second}이어도 다른 실행에서 다시 보내지 않는다`, async () => {
        h.setWatchList([ITEM, { name: '항목2', org: '2' }]);
        world.list['1'] = [];
        world.list['2'] = [];
        await h.run();
        world.list['1'] = [ord({ serial: '1', ...a })];
        delete world.list['2'];
        await h.run();
        assert.equal(world.sent.length, 1);
        world.list['2'] = [ord({ serial: '1', ...b })];
        delete world.list['1'];
        await h.run();
        assert.equal(world.sent.length, 1);
        assert.equal(await h.savedPromKey('항목2', '1'), '20260101-1', '보내지 않아도 대기열에서는 확정한다');
        assert.equal((await h.savedComparisons()).length, 1);
        // 같은 조례가 정말로 다시 개정되면 알린다.
        world.list['2'] = [ord({ serial: '1', ...b, date: '20260202', no: '2' })];
        await h.run();
        assert.equal(world.sent.length, 2);
      });
    }
  }

  test('항목 간 식별자 불일치: 이름으로 남은 발송 이력은 일련번호와 자치법규ID가 새로 생겨도 이어진다', async () => {
    h.setWatchList([ITEM, { name: '항목2', org: '2' }]);
    world.list['1'] = [];
    world.list['2'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: '1', title: '같은 조례' })];
    delete world.list['2'];
    await h.run();
    world.list['2'] = [ord({ serial: '9', title: '같은 조례', ordinId: 'L1' })];
    await h.run();
    assert.equal(world.sent.length, 1);
  });

  const CHANNEL = { id: -100123, type: 'channel', username: 'JeonjuNews' };
  for (const ids of [['@jeonjunews', '-100123'], ['-100123', '@jeonjunews']]) {
    test(`같은 채팅을 이름과 숫자 id로 함께 등록해도 한 번만 보낸다 (${ids[0]} 먼저)`, async () => {
      h.setWatchList([ITEM]);
      h.setRecipients(ids);
      for (const id of ids) world.chats[id] = CHANNEL;
      world.list['1'] = [];
      await h.run();
      world.list['1'] = many(3);
      await h.run();
      await h.run();
      assert.equal(world.sent.length, 3);
      assert.ok(await h.savedPromKey('항목', '1000'));
    });
  }

  /** 수신자 2곳 중 한 곳에만 보내고 한도가 끝나는 상황: 목록 1 + 새 본문 1 + 개정 전 본문 1 + 발송 1 = 4건. */
  const useSplitAlert = async (recipients) => {
    h.setEnv('ARTICLE_BACKFILL_LIMIT', '0');
    h.setWatchList([ITEM]);
    h.setRecipients(recipients);
    world.list['1'] = [ord({ serial: '1', ordinId: 'L1' })];
    await h.run();
    world.list['1'] = [ord({ serial: '2', ordinId: 'L1', no: '2', date: '20260202' })];
    h.setEnv('MAX_EXTERNAL_REQUESTS', '4');
  };

  test('한도로 수신자 2곳 중 한 곳만 받은 변경: 확정 전이라도 이력이 남아 다음 실행은 나머지 한 곳에만 보낸다', async () => {
    await useSplitAlert(['chat_a', 'chat_b']);
    const first = await h.run();
    assert.deepEqual([first.alertsSent, first.alertsDeferred, first.pendingChanges], [1, 1, 1]);
    assert.deepEqual(chats(), ['chat_a']);
    assert.equal(await h.savedPromKey('항목', '2'), undefined, '아직 확정하지 않았다');
    const second = await h.run();
    assert.deepEqual([second.changes, second.alertsSent, second.pendingChanges], [1, 1, 0]);
    await h.run();
    assert.deepEqual(chats(), ['chat_a', 'chat_b']);
  });

  test('같은 채팅의 두 주소 사이에서 한도가 끝나도 다음 실행이 같은 채팅에 다시 보내지 않는다', async () => {
    await useSplitAlert(['@jeonjunews', '-100123']);
    for (const id of ['@jeonjunews', '-100123']) world.chats[id] = CHANNEL;
    await h.run();
    await h.run();
    assert.equal(world.sent.length, 1);
  });

  test('텔레그램이 HTTP 200으로 받은 알림은 응답 본문을 읽지 못해도 다시 보내지 않는다', async () => {
    h.setWatchList([ITEM]);
    h.setRecipients(['chat_a', 'chat_b']);
    world.list['1'] = [];
    await h.run();
    world.list['1'] = many(3);
    world.unreadableReplies = true;
    const summary = await h.run();
    world.unreadableReplies = false;
    await h.run();
    assert.equal(new Set(sentKeys()).size, 6);
    assert.equal(world.sent.length, 6);
    assert.deepEqual([summary.alertsSent, summary.alertsFailed], [6, 0]);
  });

  test('서로 다른 채팅은 각각 한 번씩 받는다', async () => {
    h.setWatchList([ITEM]);
    h.setRecipients(['11', '-22']);
    world.chats['11'] = { id: 11, type: 'private', username: 'someone' };
    world.chats['-22'] = { id: -22, type: 'group' };
    world.list['1'] = [];
    await h.run();
    world.list['1'] = many(2);
    await h.run();
    assert.deepEqual(chats(), ['-22', '-22', '11', '11']);
  });

  test('발송 직후 실행이 끊겨도 이미 받은 수신자에게 다시 보내지 않는다', async () => {
    h.setWatchList([ITEM]);
    h.setRecipients(['chat_a', 'chat_b']);
    world.list['1'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: '1' })];
    world.onSpacing = () => { throw new Error('mock 실행 중단'); };
    await Promise.resolve(h.run()).catch(() => {});
    assert.deepEqual(chats(), ['chat_a']);
    world.onSpacing = null;
    await h.run();
    assert.deepEqual(chats(), ['chat_a', 'chat_b']);
  });

  // --- f. 기준선 분할 수집 ---
  test('분할 수집: 수집 중에 새로 공포된 조례와 개정은 놓치지 않고 알린다', async () => {
    h.setWatchList([ITEM]);
    h.setEnv('LIST_MAX_PAGES', '2');
    const all = many(450);
    world.list['1'] = all;
    await h.run();
    world.list['1'] = [
      ord({ serial: 'new', date: '20260301' }),
      ord({ serial: '1005', title: '조례 5', date: '20260228', no: '1' }),
      ...all.filter((o) => o.자치법규일련번호 !== '1005'),
    ];
    const done = [];
    for (let i = 0; i < 6; i++) done.push(...(await h.run()).baselined);
    assert.deepEqual(done, ['항목']);
    assert.equal(world.sent.length, 2);
  });

  test('분할 수집: 중간에 조례가 폐지돼 목록이 당겨져도 빠뜨리거나 신규로 알리지 않는다', async () => {
    h.setWatchList([ITEM]);
    h.setEnv('LIST_MAX_PAGES', '2');
    const all = many(450);
    world.list['1'] = all;
    await h.run();
    world.list['1'] = all.filter((_, i) => i % 40 !== 7);
    for (let i = 0; i < 12; i++) await h.run();
    assert.equal(world.sent.length, 0);
    assert.ok(await h.savedPromKey('항목', '1200'));
  });

  test('분할 수집: 이전 버전 상태를 이어받는 동안에도 옛 조례를 알리지 않는다', async () => {
    const all = many(450);
    h.setWatchList([ITEM]);
    h.setEnv('LIST_MAX_PAGES', '2');
    await h.seedLegacyState({ 항목: Object.fromEntries(all.slice(0, 50).map((o) => [o.자치법규일련번호, `${o.공포일자}-${o.공포번호}`])) });
    world.list['1'] = [ord({ serial: 'new', date: '20260301' }), ...all];
    const done = [];
    for (let i = 0; i < 6; i++) done.push(...(await h.run()).baselined);
    assert.deepEqual(done, ['항목']);
    assert.equal(world.sent.length, 1);
  });

  // --- g. 지역별 구독 ---
  const REGIONS = [
    { name: '전북 조례', org: '1' }, { name: '전주 조례', org: '2' },
    { name: '경남 조례', org: '3', optIn: true }, { name: '창원 조례', org: '4', optIn: true },
  ];

  test('지역 구독: 신규 지역은 명시적으로 구독한 사람에게만, 기존 구독자에게는 기존 지역만 보낸다', async () => {
    h.setWatchList(REGIONS);
    h.setRecipients(['default']);
    await h.seedSubscribers({ all: ['legacy'], '창원 조례': ['cw'] });
    for (const { org } of REGIONS) world.list[org] = [ord({ serial: `${org}-0` })];
    await h.run();
    assert.equal(world.sent.length, 0);
    for (const { org } of REGIONS) world.list[org].unshift(ord({ serial: `${org}-9`, title: `새 조례 ${org}`, date: '20260201' }));
    await h.run();
    const got = (chat) => world.sent.filter((m) => m.chat_id === chat).map((m) => /새 조례 (\d)/.exec(m.text)[1]).sort().join();
    assert.equal(got('default'), '1,2');
    assert.equal(got('legacy'), '1,2');
    assert.equal(got('cw'), '4');
    assert.equal(await h.savedPromKey('경남 조례', '3-9'), '20260201-1', '받을 사람이 없어도 기록은 확정한다');
    await h.seedSubscribers({ '경남 조례': ['late'] });
    await h.run();
    assert.equal(got('late'), '', '구독 이전의 변경을 뒤늦게 보내지 않는다');
  });

  test('지역 구독: 받을 사람이 없는 변경에는 비교용 본문을 조회하지 않되 스냅샷은 새 본문으로 바꾼다', async () => {
    h.setWatchList([REGIONS[2]]);
    world.list['3'] = [ord({ serial: '1' })];
    world.articles['1'] = '옛 본문';
    await h.run();
    world.list['3'] = [ord({ serial: '1', date: '20260202', no: '2' })];
    world.articles['1'] = '새 본문';
    await h.run();
    assert.equal(world.detailCalls.length, 2);
    assert.equal((await h.savedSnapshot('1'))['3'].content, '새 본문');
  });

  // --- 기관명 필터 (orgName): 도 코드로 조회하면 관할 시군 조례까지 온다 ---
  const DO = '전북특별자치도';
  const DO_ITEM = { ...ITEM, orgName: DO };
  const sentTitles = () => world.sent.map((m) => /<b>조례명<\/b>: (.*)/.exec(m.text)[1]).sort();

  test('기관명 필터: 도 자체 조례만 알리고 기록하며, 시군·교육청·기관명 없는 조례는 뒤 페이지에서도 알리지 않는다', async () => {
    h.setWatchList([DO_ITEM]);
    const old = many(150).map((o) => ({ ...o, 지자체기관명: DO }));
    world.list['1'] = old;
    await h.run();
    const date = daysAgo(1);
    const cities = ['전북특별자치도 군산시', '전주시', '전북특별자치도교육청', ''].map((org, i) => ord({ serial: `c${i}`, title: `남의 조례 ${i}`, org, date }));
    world.list['1'] = [
      ...cities, ord({ serial: 'do', title: '도 조례', org: DO, date }), ...old.slice(0, 120),
      ord({ serial: 'late', title: '뒤 페이지 남의 조례', org: '남원시', date: '20250900' }), ...old.slice(120),
    ];
    const summary = await h.run();
    await h.run();
    assert.deepEqual(sentTitles(), ['도 조례']);
    assert.deepEqual([summary.changes, summary.pendingChanges], [1, 0]);
    assert.deepEqual((await h.savedChanges()).map((c) => c.title), ['도 조례'], '/recent에도 도 자체 조례만 기록한다');
    // 도 조례의 개정은 계속 알리고, 시군 조례의 개정은 알리지 않는다.
    world.list['1'] = [
      ord({ serial: 'do', title: '도 조례', org: DO, date: daysAgo(0), no: '2' }), { ...cities[0], 공포일자: daysAgo(0), 공포번호: '2' }, ...old,
    ];
    await h.run();
    assert.deepEqual(sentTitles(), ['도 조례', '도 조례']);
  });

  test('기관명 필터: 운영 중에 켜거나 꺼도 기준선을 다시 잡지 않고, 옛 조례도 쏟아지지 않는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = many(150).map((o, i) => ({ ...o, 지자체기관명: i % 3 ? '군산시' : DO }));
    await h.run();
    // 켜는 바로 그 실행에 올라온 도 조례도 놓치지 않는다.
    world.list['1'].unshift(ord({ serial: 'do', title: '도 조례', org: DO, date: '20260301' }), ord({ serial: 'c', title: '군산 조례', org: '군산시', date: '20260301' }));
    h.setWatchList([DO_ITEM]);
    assert.deepEqual((await h.run()).baselined, []);
    assert.deepEqual(sentTitles(), ['도 조례']);
    h.setWatchList([ITEM]);
    assert.deepEqual((await h.run()).baselined, []);
    assert.deepEqual(sentTitles(), ['도 조례'], '제외했던 조례도 기록해 두므로 필터를 꺼도 신규로 쏟아지지 않는다');
  });

  test('기관명 필터: 대기열에 섞인 시군 조례는 보내지 않고 정리하며, 도 조례와 시군 항목의 대기 건은 그대로 보낸다', async () => {
    const city = { name: '전주', org: '2' };
    h.setWatchList([ITEM, city]);
    const base = (org, serial) => ord({ serial, title: `조례 ${serial}`, org, ordinId: `L${serial}` });
    world.list['1'] = [base(DO, 'do'), base('전주시', 'jj'), base('군산시', 'gs')];
    world.list['2'] = [base('전주시', 'jj')];
    for (const id of ['do', 'jj', 'gs']) world.articles[id] = '옛 내용';
    await h.run();
    const amended = (o) => ({ ...o, 공포일자: daysAgo(1), 공포번호: '2' });
    world.list['1'] = world.list['1'].map(amended);
    world.list['2'] = world.list['2'].map(amended);
    for (const id of ['do', 'jj', 'gs']) world.articles[id] = '새 내용';
    world.failChats.add('chat_a');
    await h.run();
    assert.equal(world.sent.length, 0);
    const history = await h.savedChanges();
    assert.equal(history.length, 4);

    world.failChats.clear();
    h.setWatchList([DO_ITEM, city]);
    await h.seedSubscribers({ 항목: ['도구독자'] });
    const summary = await h.run();
    assert.deepEqual(world.sent.map((m) => `${m.chat_id}|${/조례 \w+/.exec(m.text)[0]}`).sort(), ['chat_a|조례 do', 'chat_a|조례 jj', '도구독자|조례 do']);
    assert.match(world.sent.find((m) => /조례 jj/.test(m.text)).text, /\] 전주</);
    assert.deepEqual([summary.changes, summary.pendingChanges, summary.outOfScopeCleared], [2, 0, 2]);
    for (const id of ['do', 'jj', 'gs']) assert.equal(await h.savedPromKey('항목', id), `${daysAgo(1)}-2`);
    const byKey = (a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b));
    assert.deepEqual((await h.savedChanges()).sort(byKey), history.sort(byKey), '과거 기록은 지우지도 늘리지도 않는다');
    assert.deepEqual((await h.savedComparisons()).map((c) => c.status), ['compared', 'compared', 'compared'], '보내지 않은 변경의 비교도 대기 상태로 남지 않는다');
    await h.run();
    assert.equal(world.sent.length, 3);
  });

  test('기관명 필터: 시군 항목의 조회가 실패한 실행에서 도 대기열만 정리해도, 시군 항목은 다음 실행에서 보낸다', async () => {
    const city = { name: '전주', org: '2' };
    h.setWatchList([ITEM, city]);
    world.list['1'] = [];
    world.list['2'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: 'jj' })];
    world.list['2'] = [ord({ serial: 'jj' })];
    world.failChats.add('chat_a');
    await h.run();
    world.failChats.clear();
    h.setWatchList([DO_ITEM, city]);
    world.failListPages.add('2:1');
    assert.equal((await h.run()).outOfScopeCleared, 1);
    assert.equal(world.sent.length, 0);
    world.failListPages.clear();
    await h.run();
    await h.run();
    assert.equal(world.sent.length, 1);
  });

  test('기관명 필터: 첫 페이지에 맞는 기관이 하나도 없으면 설정 오류일 수 있음을 요약에 남긴다', async () => {
    h.setWatchList([{ ...DO_ITEM, orgName: '잘못 적은 이름' }]);
    world.list['1'] = [ord({ serial: '1', org: DO })];
    assert.deepEqual((await h.run()).orgNameUnmatched, ['항목']);
    h.setWatchList([DO_ITEM]);
    assert.deepEqual((await h.run()).orgNameUnmatched, []);
  });

  test('항목 이름(키)을 바꾸면 무음으로 기준선을 새로 잡지만, 이전 이름의 구독과 대기열은 이어지지 않는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '1' })];
    await h.run();
    await h.seedSubscribers({ 항목: ['구독자'] });
    world.list['1'].unshift(ord({ serial: '2', date: '20260201' }));
    world.failChats.add('chat_a').add('구독자');
    await h.run();
    world.failChats.clear();
    h.setWatchList([{ ...ITEM, name: '새 이름' }]);
    assert.deepEqual((await h.run()).baselined, ['새 이름']);
    assert.equal(world.sent.length, 0);
    world.list['1'].unshift(ord({ serial: '3', date: '20260301' }));
    await h.run();
    assert.deepEqual(chats(), ['chat_a']);
  });

  // --- h. 최근 변경 기록 (/recent) ---
  const kinds = async () => (await h.savedChanges()).map((c) => [c.title, c.kind]).sort();

  test('변경 기록: 신규와 개정을 필요한 정보와 함께 한 번만 저장한다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '1', title: '고친 조례', date: '20200101' })];
    await h.run();
    assert.deepEqual(await h.savedChanges(), []);
    world.list['1'] = [
      ord({ serial: '2', title: '새 조례', date: daysAgo(1), no: '20', org: '전주시' }),
      ord({ serial: '1', title: '고친 조례', date: daysAgo(2), no: '19', revision: '일부개정' }),
    ];
    await h.run();
    await h.run();
    assert.deepEqual(await kinds(), [['고친 조례', 'amended'], ['새 조례', 'new']]);
    const { detectedAt, ordinanceKey, ...saved } = (await h.savedChanges()).find((c) => c.kind === 'new');
    assert.ok(Math.abs(Date.now() - Date.parse(detectedAt)) < 60000);
    assert.ok(ordinanceKey);
    assert.deepEqual(saved, {
      itemKey: '항목', promKey: `${daysAgo(1)}-20`, title: '새 조례', orgName: '전주시', kind: 'new', revision: '',
      promDate: daysAgo(1), promNo: '20', url: 'https://www.law.go.kr/LSW/ordinInfoP.do?ordinSeq=2',
    });
  });

  test('변경 기록: 발송에 실패해도 감지한 때에 기록하고, 재시도해도 중복되거나 시각이 바뀌지 않는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: '1', date: daysAgo(1) })];
    world.failChats.add('chat_a');
    await h.run();
    const first = await h.savedChanges();
    assert.equal(first.length, 1);
    world.failChats.clear();
    await h.run();
    assert.equal(world.sent.length, 1);
    assert.deepEqual(await h.savedChanges(), first);
  });

  test('변경 기록: 여러 항목에 걸린 조례는 항목마다 기록한다', async () => {
    h.setWatchList([ITEM, { name: '항목2', org: '2' }]);
    world.list['1'] = [];
    world.list['2'] = [];
    await h.run();
    world.list['1'] = [ord({ serial: '1' })];
    world.list['2'] = [ord({ serial: '1' })];
    await h.run();
    assert.deepEqual((await h.savedChanges()).map((c) => c.itemKey).sort(), ['항목', '항목2']);
  });

  test('변경 기록: 기준선 수집 중에는 최근 90일 안에 공포된 조례만 "최근 공포"로 기록한다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [
      ord({ serial: '1', title: '최근', date: daysAgo(10) }), ord({ serial: '2', title: '89일 전', date: daysAgo(89) }),
      ord({ serial: '3', title: '91일 전', date: daysAgo(91) }), ord({ serial: '4', title: '옛 조례', date: '20100101' }),
      ord({ serial: '5', title: '날짜 없음', date: '' }),
    ];
    await h.run();
    await h.run();
    assert.deepEqual(await kinds(), [['89일 전', 'recent'], ['최근', 'recent']]);
    assert.equal(world.sent.length, 0);
  });

  test('변경 기록: 기준선이 이미 끝난 배포도 다음 실행에서 최근 공포 조례를 채운다', async () => {
    h.setWatchList([ITEM]);
    const date = daysAgo(5);
    await h.seedLegacyState({
      항목: { 1: `${date}-1` },
      __meta: { baselines: { 항목: { at: '2026-01-01T00:00:00Z', scope: '["1","","","",""]' } } },
    });
    world.list['1'] = [ord({ serial: '1', title: '이미 아는 조례', date })];
    await h.run();
    assert.deepEqual(await kinds(), [['이미 아는 조례', 'recent']]);
    assert.equal(world.sent.length, 0);
  });

  test('변경 기록: 최근 공포로 기록한 조례가 다시 개정되면 개정으로 따로 기록한다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '1', title: '조례', date: daysAgo(20) })];
    await h.run();
    world.list['1'] = [ord({ serial: '1', title: '조례', date: daysAgo(1), no: '2' })];
    await h.run();
    assert.deepEqual(await kinds(), [['조례', 'amended'], ['조례', 'recent']]);
  });

  test('변경 기록: 법제처 상세링크에 든 API 키를 저장하지 않는다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [{ ...ord({ serial: '1', date: daysAgo(1) }), 자치법규상세링크: '/DRF/lawService.do?OC=test_oc&target=ordin&MST=1' }];
    await h.run();
    const saved = await h.savedChanges();
    assert.equal(saved.length, 1);
    assert.doesNotMatch(JSON.stringify(saved), /OC=|test_oc/);
  });

  // --- i. API 키(OC) 노출 방지 ---
  const FAKE_OC = 'fake-oc-value';
  const drfLink = (serial) => `/DRF/lawService.do?OC=${FAKE_OC}&target=ordin&MST=${serial}&type=HTML`;

  test('알림 링크는 상세링크 대신 일련번호로 만든 공개 주소를 쓴다', async () => {
    h.setEnv('LAW_OC', FAKE_OC);
    h.setWatchList([ITEM]);
    world.list['1'] = [];
    await h.run();
    world.list['1'] = [{ ...ord({ serial: '77', date: daysAgo(1) }), 자치법규상세링크: drfLink('77') }];
    await h.run();
    assert.equal(world.sent.length, 1);
    assert.match(world.sent[0].text, /href="https:\/\/www\.law\.go\.kr\/LSW\/ordinInfoP\.do\?ordinSeq=77"/);
    assert.doesNotMatch(world.sent[0].text, /OC=|fake-oc-value/);
  });

  test('이전 버전이 재시도 대기열에 저장한 상세링크도 발송하지 않는다', async () => {
    h.setWatchList([ITEM]);
    const scope = '["1","","","",""]';
    await h.seedLegacyState({
      항목: {},
      __meta: {
        baselines: { 항목: { at: '2026-01-01T00:00:00Z', scope } },
        progress: { 항목: {
          mode: 'normal', scope, nextPage: 2, totalPages: 0, head: '', boundary: '', backfillCursor: '',
          retry: [{ id: '77', ordinId: '', title: '밀린 조례', promDate: daysAgo(1), promNo: '1', orgName: '전주시', type: '조례', revisionType: '', url: `https://www.law.go.kr${drfLink('77')}` }],
        } },
      },
    });
    world.list['1'] = [];
    await h.run();
    assert.equal(world.sent.length, 1);
    assert.match(world.sent[0].text, /밀린 조례[^]*ordinInfoP\.do\?ordinSeq=77"/);
    assert.doesNotMatch(world.sent[0].text, /OC=|fake-oc-value/);
  });

  for (const [name, onList] of [
    ['응답 구조를 알 수 없을 때', () => ({ OrdinSearch: { resultCode: '00', totalCnt: '1', 링크: drfLink('1') } })],
    ['경고 코드가 올 때', () => ({ OrdinSearch: { resultCode: '99', resultMsg: `잘못된 인증키 ${FAKE_OC}`, totalCnt: '0' } })],
    ['인증에 실패할 때', () => ({ result: '실패', msg: `요청 주소 ${drfLink('1')}` })],
    ['네트워크 오류가 날 때', () => { throw new Error(`request to https://www.law.go.kr${drfLink('1')} failed`); }],
  ]) {
    test(`로그에 API 키를 남기지 않는다: ${name}`, async (t) => {
      h.setEnv('LAW_OC', FAKE_OC);
      h.setWatchList([ITEM]);
      const mocks = ['log', 'warn', 'error'].map((level) => t.mock.method(console, level, () => {}));
      world.onList = onList;
      await h.run();
      const logged = mocks.flatMap((m) => m.mock.calls.map((c) => c.arguments.join(' '))).join('\n');
      assert.match(logged, /\[LawAPI\] Failed to fetch/);
      assert.ok(!logged.includes(FAKE_OC), '로그에 API 키가 있음');
    });
  }

  test('변경 기록: 1년이 지난 최근 공포 기록은 지운다', async (t) => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '1', date: daysAgo(1) })];
    await h.run();
    assert.equal((await h.savedChanges()).length, 1);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 366 * 86400000 });
    await h.run();
    assert.equal((await h.savedChanges()).length, 0);
  });

  // --- j. 조문 비교 저장 ---
  /** 조례 하나를 기준선(본문 스냅샷 포함)까지 잡는다. */
  const seedOne = async (articles, items = [ITEM]) => {
    h.setWatchList(items);
    for (const { org } of items) world.list[org] = [ord({ serial: '1', ordinId: 'L1' })];
    if (articles !== undefined) world.articles['1'] = articles;
    await h.run();
  };
  const amend = (articles, { no = '2', date = '20260202', orgs = ['1'] } = {}) => {
    for (const org of orgs) world.list[org] = [ord({ serial: '1', ordinId: 'L1', no, date })];
    if (articles !== undefined) world.articles['1'] = articles;
  };
  const comparisonOf = async (promKey = '20260202-2') => (await h.savedComparisons()).find((c) => c.promKey === promKey);
  const diffs = (c) => c.articles.map(({ no, type, before, after }) => [no, type, before, after]);
  const FROM_TO = [['3', '개정', '옛 내용', '새 내용']];

  test('조문 비교: 신설·개정·삭제 조문의 전후 전문을 저장하고, 텔레그램 요약과 일치한다', async () => {
    const long = '가나다 '.repeat(200);
    await seedOne({ 1: '그대로', 2: `${long}옛 끝`, 3: '없어질 조문' });
    amend({ 1: '그대로', 2: `${long}새 끝`, 4: '새로 생긴 조문' });
    await h.run();
    const saved = await comparisonOf();
    assert.equal(saved.status, 'compared');
    assert.equal(saved.ordinanceKey, 'id:L1');
    assert.equal(saved.previousPromKey, '20260101-1');
    assert.deepEqual(diffs(saved), [
      ['2', '개정', `${long}옛 끝`, `${long}새 끝`], ['3', '삭제', '없어질 조문', null], ['4', '신설', null, '새로 생긴 조문'],
    ]);
    assert.ok(world.sent[0].text.endsWith(formatArticleChangesSummary(saved.articles)));
    assert.match(world.sent[0].text, /변경된 조문 \(3건\)/);
  });

  test('조문 비교: 신규 제정은 new로 저장한다', async () => {
    h.setWatchList([ITEM]);
    world.list['1'] = [];
    await h.run();
    world.articles['1'] = '내용';
    amend();
    await h.run();
    const saved = await comparisonOf();
    assert.equal(saved.status, 'new');
    assert.deepEqual(saved.articles, []);
  });

  test('조문 비교: 개정 전 본문이 없으면 no_previous로 저장한다', async () => {
    h.setEnv('ARTICLE_BACKFILL_LIMIT', '0');
    await seedOne('옛 내용');
    amend('새 내용');
    await h.run();
    assert.equal((await comparisonOf()).status, 'no_previous');
  });

  test('조문 비교: 조문이 그대로면 unchanged, 새 본문에 조문이 없으면 no_articles로 저장한다', async () => {
    await seedOne('같은 내용');
    amend();
    await h.run();
    assert.equal((await comparisonOf()).status, 'unchanged');
    amend({}, { no: '3', date: '20260303' });
    await h.run();
    assert.equal((await comparisonOf('20260303-3')).status, 'no_articles');
  });

  test('조문 비교: 새 본문 조회에 실패하면 pending으로 두고, 이후 조문 저장 때 완성한다', async () => {
    await seedOne('옛 내용');
    amend('새 내용');
    world.failDetails.add('1');
    await h.run();
    assert.equal(world.sent.length, 1);
    assert.equal((await comparisonOf()).status, 'pending');
    world.failDetails.clear();
    await h.run();
    const saved = await comparisonOf();
    assert.equal(saved.status, 'compared');
    assert.deepEqual(diffs(saved), FROM_TO);
    assert.equal(world.sent.length, 1);
  });

  test('조문 비교: 받을 사람이 없는 항목도 추가 요청 없이 비교를 저장한다', async () => {
    h.setRecipients([]);
    await seedOne('옛 내용');
    amend('새 내용');
    const before = world.requests();
    await h.run();
    assert.equal(world.requests() - before, 2, '첫 페이지 1건 + 조문 저장 1건');
    assert.deepEqual(diffs(await comparisonOf()), FROM_TO);
  });

  test('조문 비교: 받을 사람이 없어도 일련번호가 바뀐 개정을 이전 본문과 비교한다', async () => {
    h.setRecipients([]);
    await seedOne('옛 내용');
    world.list['1'] = [ord({ serial: '9', ordinId: 'L1', no: '2', date: '20260202' })];
    world.articles['9'] = '새 내용';
    await h.run();
    assert.deepEqual(diffs(await comparisonOf()), FROM_TO);
  });

  test('조문 비교: 대기 중인 비교는 쌓인 조문 저장보다 먼저 처리한다', async () => {
    h.setRecipients([]);
    await seedOne('옛 내용');
    h.setEnv('ARTICLE_BACKFILL_LIMIT', '1');
    amend('새 내용');
    world.list['1'].push(...many(30, '0'));
    await h.run();
    assert.equal((await comparisonOf()).status, 'compared');
  });

  test('조문 비교: 일부 수신자 재시도 때 본문 조회가 실패해도 저장한 비교를 지키고 같은 내용을 보낸다', async () => {
    h.setRecipients(['chat_a', 'chat_b']);
    await seedOne('옛 내용');
    amend('새 내용');
    world.failChats.add('chat_b');
    await h.run();
    world.failChats.clear();
    world.failDetails.add('1');
    await h.run();
    assert.deepEqual(diffs(await comparisonOf()), FROM_TO);
    assert.equal(world.sent.length, 2);
    assert.equal(world.sent[1].text, world.sent[0].text);
  });

  test('조문 비교: 다른 항목이 늦게 감지해도 먼저 저장한 비교를 덮어쓰지 않는다', async () => {
    await seedOne('옛 내용', [ITEM, { name: '항목2', org: '2' }]);
    amend('새 내용');
    world.failListPages.add('2:1');
    await h.run();
    world.failListPages.clear();
    amend(undefined, { orgs: ['2'] });
    await h.run();
    assert.equal((await h.savedComparisons()).length, 1);
    assert.deepEqual(diffs(await comparisonOf()), FROM_TO);
  });

  test('조문 비교: 한도 때문에 발송이 밀리면 pending으로 두고 다음 실행에서 비교한다', async () => {
    await seedOne('옛 내용');
    amend('새 내용');
    h.setEnv('MAX_EXTERNAL_REQUESTS', '2');
    await h.run();
    assert.equal((await comparisonOf()).status, 'pending');
    h.setEnv('MAX_EXTERNAL_REQUESTS', '45');
    await h.run();
    assert.deepEqual(diffs(await comparisonOf()), FROM_TO);
  });

  test('조문 비교: 완성하기 전에 다시 개정되면 앞 건은 missed로 남기고 잘못된 비교를 만들지 않는다', async () => {
    await seedOne('옛 내용');
    amend('중간 내용');
    world.failDetails.add('1');
    await h.run();
    amend('새 내용', { no: '3', date: '20260303' });
    world.failDetails.clear();
    await h.run();
    await h.run();
    assert.equal((await comparisonOf()).status, 'missed');
    assert.equal((await comparisonOf('20260303-3')).status, 'no_previous');
  });

  test('조문 비교: 저장 한도를 넘는 전문은 빼고 조문 목록과 미리보기만 남긴다', async () => {
    await seedOne(`옛 ${'가'.repeat(400000)}`);
    amend(`새 ${'가'.repeat(400000)}`);
    await h.run();
    const saved = await comparisonOf();
    assert.equal(saved.status, 'compared');
    assert.equal(saved.textOmitted, true);
    assert.deepEqual(diffs(saved), [['3', '개정', null, null]]);
    assert.ok(saved.articles[0].preview);
  });

  test('조문 비교: 본문에 든 API 키를 저장하지 않는다', async () => {
    h.setEnv('LAW_OC', 'fake-oc-value');
    await seedOne('그림 /flDownload.do?OC=fake-oc-value&id=1 옛');
    amend('그림 /flDownload.do?OC=fake-oc-value&id=1 새');
    await h.run();
    const saved = await comparisonOf();
    assert.equal(saved.status, 'compared');
    assert.doesNotMatch(JSON.stringify(saved), /fake-oc-value/);
  });

  test('보관 정책: 최근 공포는 1년, 감지한 변경과 비교는 5년 보관한다', async (t) => {
    h.setWatchList([ITEM]);
    world.list['1'] = [ord({ serial: '1', ordinId: 'L1', date: daysAgo(20) })];
    world.articles['1'] = '옛 내용';
    await h.run();
    const date = daysAgo(1);
    amend('새 내용', { date });
    await h.run();
    const start = Date.now();
    assert.deepEqual((await h.savedChanges()).map((c) => c.kind).sort(), ['amended', 'recent']);
    t.mock.timers.enable({ apis: ['Date'], now: start + 366 * 86400000 });
    await h.run();
    assert.deepEqual((await h.savedChanges()).map((c) => c.kind), ['amended']);
    assert.equal((await comparisonOf(`${date}-2`)).status, 'compared');
    t.mock.timers.setTime(start + (5 * 365 + 1) * 86400000);
    await h.run();
    assert.equal((await h.savedChanges()).length, 0);
    assert.equal((await h.savedComparisons()).length, 0);
  });
}
