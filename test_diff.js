import fs from 'fs/promises';
import axios from 'axios';
import { monitor } from './src/monitor.js';

// Override process env variables for testing
process.env.LAW_OC = 'test_oc_key';
process.env.TELEGRAM_BOT_TOKEN = 'test_bot_token';
process.env.TELEGRAM_CHAT_ID = 'test_chat_id';

function ordinanceListResponse(id, promDate, promNo) {
  return {
    OrdinanceSearch: {
      Result: { Code: '1', Msg: 'Success' },
      totalCnt: '1',
      ordin: [
        {
          자치법규일련번호: id,
          자치법규명: '테스트 복지 조례',
          공포일자: promDate,
          공포번호: promNo,
          지자체명: '테스트시',
          법령종류명: '조례',
        },
      ],
    },
  };
}

function articleDetailResponse(no, title, content) {
  return {
    LawService: {
      조문: {
        조: [
          { 조문여부: 'Y', 조문번호: no, 조제목: title, 조내용: content },
        ],
      },
    },
  };
}

async function runTests() {
  console.log('🧪 Starting Integration Test for Diff and Notification Logic...');

  const configPath = 'config.json';
  const statePath = 'state.json';
  const articlesStatePath = 'articles_state.json';
  const subscribersPath = 'subscribers.json';
  const recentChangesPath = 'recent_changes.json';
  const comparisonsPath = 'change_comparisons.json';

  // Save original config/state to restore later
  let originalConfig = null;
  let originalState = null;
  let originalArticlesState = null;
  let originalSubscribers = null;
  let originalRecentChanges = null;
  let originalComparisons = null;

  try { originalConfig = await fs.readFile(configPath, 'utf-8'); } catch (e) {}
  try { originalState = await fs.readFile(statePath, 'utf-8'); } catch (e) {}
  try { originalArticlesState = await fs.readFile(articlesStatePath, 'utf-8'); } catch (e) {}
  try { originalSubscribers = await fs.readFile(subscribersPath, 'utf-8'); } catch (e) {}
  try { originalRecentChanges = await fs.readFile(recentChangesPath, 'utf-8'); } catch (e) {}
  try { originalComparisons = await fs.readFile(comparisonsPath, 'utf-8'); } catch (e) {}

  try {
    // 1. Prepare test config
    const testConfig = {
      watchList: [
        {
          name: "테스트 감시 대상",
          org: "9999999",
          display: 5
        }
      ]
    };
    await fs.writeFile(configPath, JSON.stringify(testConfig, null, 2), 'utf-8');

    // 2. Ensure state files are deleted for Initial Run Test
    try { await fs.unlink(statePath); } catch (e) {}
    try { await fs.unlink(articlesStatePath); } catch (e) {}

    let postCallCount = 0;
    const sentMessages = [];

    // listResponses keyed by `org` param, so multiple watchList items can be
    // mocked independently in the same run (needed for chatIds routing test).
    let listResponses = {};
    let detailResponse = null;

    // Mock axios.get, branching by which Law API endpoint is being hit.
    axios.get = async (url, cfg) => {
      if (url.includes('lawService.do')) {
        return { data: detailResponse ?? { LawService: { 조문: { 조: [] } } } };
      }
      const org = cfg?.params?.org;
      return { data: listResponses[org] ?? { OrdinanceSearch: { Result: { Code: '1', Msg: 'ok' }, ordin: [] } } };
    };

    // Mock axios.post (Telegram API)
    axios.post = async (url, body) => {
      postCallCount++;
      console.log(`[Mock Axios POST] chat_id=${body.chat_id}`);
      sentMessages.push(body);
      return { data: { ok: true } };
    };

    // --- TEST CASE 1: Initial Shield (최초 실행 방어) ---
    console.log('\n--- Test Case 1: Initial Run (Shielding) ---');
    listResponses = { '9999999': ordinanceListResponse('1001', '20260706', '제10호') };
    await monitor();

    if (postCallCount > 0) {
      throw new Error('FAIL: Telegram message sent on initial run!');
    }
    console.log('PASS: Initial run shielded notifications.');

    const stateData = JSON.parse(await fs.readFile(statePath, 'utf-8'));
    const savedVal = stateData['테스트 감시 대상']?.['1001'];
    if (savedVal !== '20260706-제10호') {
      throw new Error(`FAIL: state.json was not updated correctly. Saved value: ${savedVal}`);
    }
    console.log('PASS: state.json was initialized correctly.');

    // --- TEST CASE 2: No Changes (중복 전송 방지) ---
    console.log('\n--- Test Case 2: No Changes Run ---');
    postCallCount = 0;

    await monitor();

    if (postCallCount > 0) {
      throw new Error('FAIL: Telegram message sent when no changes occurred!');
    }
    console.log('PASS: Multi-run with no changes did not trigger alerts.');

    // --- TEST CASE 3: Modified Ordinance Detected (first time fetching detail → baseline only) ---
    console.log('\n--- Test Case 3: Modified Ordinance Run (article baseline, no diff shown) ---');
    postCallCount = 0;
    sentMessages.length = 0;

    listResponses = { '9999999': ordinanceListResponse('1001', '20260706', '제10-1호') };
    detailResponse = articleDetailResponse('3', '(지원대상)', '지원대상의 존속기한은 2025년 12월 31일까지로 한다.');

    await monitor();

    if (postCallCount !== 1) {
      throw new Error(`FAIL: Expected 1 Telegram message, but got ${postCallCount}`);
    }
    if (sentMessages[0].text.includes('변경된 조문')) {
      throw new Error('FAIL: Article diff summary should not appear on the first article snapshot for an ordinance.');
    }
    console.log('PASS: Correctly detected and notified modified ordinance; article baseline stored without a diff summary.');
    console.log('Alert text sent:\n', sentMessages[0].text);

    const articlesStateData = JSON.parse(await fs.readFile(articlesStatePath, 'utf-8'));
    if (!articlesStateData['1001']?.['3']) {
      throw new Error('FAIL: articles_state.json was not updated with the article snapshot.');
    }
    console.log('PASS: articles_state.json stores the article snapshot for the ordinance.');

    // --- TEST CASE 4: Modified Ordinance Again, article content actually changed → diff summary shown ---
    console.log('\n--- Test Case 4: Second Change Run (article diff summary appears) ---');
    postCallCount = 0;
    sentMessages.length = 0;

    listResponses = { '9999999': ordinanceListResponse('1001', '20260707', '제11호') };
    detailResponse = articleDetailResponse('3', '(지원대상)', '지원대상의 존속기한은 2030년 12월 31일까지로 한다.');

    await monitor();

    if (postCallCount !== 1) {
      throw new Error(`FAIL: Expected 1 Telegram message, but got ${postCallCount}`);
    }
    if (!sentMessages[0].text.includes('변경된 조문')) {
      throw new Error('FAIL: Article diff summary is missing even though article content changed.');
    }
    console.log('PASS: Article-level diff summary is appended when article content changes.');
    console.log('Alert text sent:\n', sentMessages[0].text);

    // --- TEST CASE 5: Multi-recipient routing (chatIds per watchList item) ---
    console.log('\n--- Test Case 5: Multi-recipient Routing (chatIds) ---');
    process.env.TELEGRAM_CHAT_ID = 'default1,default2';

    const routedConfig = {
      watchList: [
        { name: "복지과 감시", org: "9999999", display: 5, chatIds: ['dept_welfare'] },
        { name: "교통과 감시", org: "8888888", display: 5 } // no chatIds → falls back to default list
      ]
    };
    await fs.writeFile(configPath, JSON.stringify(routedConfig, null, 2), 'utf-8');
    try { await fs.unlink(statePath); } catch (e) {}
    try { await fs.unlink(articlesStatePath); } catch (e) {}

    detailResponse = { LawService: { 조문: { 조: [] } } }; // keep this sub-test focused on routing only

    // Baseline run for the new watchList/state — should not alert
    listResponses = {
      '9999999': ordinanceListResponse('2001', '20260101', '제1호'),
      '8888888': ordinanceListResponse('2002', '20260102', '제1호'),
    };
    postCallCount = 0;
    sentMessages.length = 0;
    await monitor();
    if (postCallCount > 0) {
      throw new Error('FAIL: Telegram message sent on initial run for the routed config!');
    }

    // Trigger a change in both watchList items
    listResponses = {
      '9999999': ordinanceListResponse('2001', '20260101', '제2호'),
      '8888888': ordinanceListResponse('2002', '20260102', '제2호'),
    };
    postCallCount = 0;
    sentMessages.length = 0;
    await monitor();

    if (postCallCount !== 3) {
      throw new Error(`FAIL: Expected 3 Telegram messages (1 dept_welfare + 2 default recipients), but got ${postCallCount}`);
    }
    const chatIdsSent = sentMessages.map((m) => m.chat_id).sort();
    const expectedChatIds = ['default1', 'default2', 'dept_welfare'].sort();
    if (JSON.stringify(chatIdsSent) !== JSON.stringify(expectedChatIds)) {
      throw new Error(`FAIL: Unexpected chat id routing. Got: ${JSON.stringify(chatIdsSent)}`);
    }
    console.log('PASS: Per-item chatIds routing and default-chatId fallback both work as expected.');

    // --- TEST CASE 6: Dynamic /subscribe-based recipients are merged additively ---
    console.log('\n--- Test Case 6: Dynamic Subscribers Merged into Recipients ---');
    await fs.writeFile(subscribersPath, JSON.stringify({
      '교통과 감시': ['subscriber_traffic'],
      'all': ['subscriber_all'],
    }, null, 2), 'utf-8');

    listResponses = {
      '9999999': ordinanceListResponse('2001', '20260101', '제3호'),
      '8888888': ordinanceListResponse('2002', '20260102', '제3호'),
    };
    postCallCount = 0;
    sentMessages.length = 0;
    await monitor();

    if (postCallCount !== 6) {
      throw new Error(`FAIL: Expected 6 Telegram messages, but got ${postCallCount}`);
    }
    const chatIdCounts = sentMessages.reduce((acc, m) => {
      acc[m.chat_id] = (acc[m.chat_id] || 0) + 1;
      return acc;
    }, {});
    const expectedCounts = { dept_welfare: 1, default1: 1, default2: 1, subscriber_traffic: 1, subscriber_all: 2 };
    const sortEntries = (obj) => JSON.stringify(Object.entries(obj).sort());
    if (sortEntries(chatIdCounts) !== sortEntries(expectedCounts)) {
      throw new Error(`FAIL: Unexpected dynamic subscriber routing. Got: ${JSON.stringify(chatIdCounts)}`);
    }
    console.log('PASS: Item-level and "all" dynamic subscribers are merged additively alongside static routing.');

    console.log('\n🎉 ALL TESTS PASSED SUCCESSFULLY! 🎉');

  } catch (error) {
    process.exitCode = 1;
    console.error('\n❌ Test execution failed:', error);
  } finally {
    // Restore original config and state files
    if (originalConfig !== null) {
      await fs.writeFile(configPath, originalConfig, 'utf-8');
    } else {
      try { await fs.unlink(configPath); } catch (e) {}
    }

    if (originalState !== null) {
      await fs.writeFile(statePath, originalState, 'utf-8');
    } else {
      try { await fs.unlink(statePath); } catch (e) {}
    }

    if (originalArticlesState !== null) {
      await fs.writeFile(articlesStatePath, originalArticlesState, 'utf-8');
    } else {
      try { await fs.unlink(articlesStatePath); } catch (e) {}
    }

    if (originalSubscribers !== null) {
      await fs.writeFile(subscribersPath, originalSubscribers, 'utf-8');
    } else {
      try { await fs.unlink(subscribersPath); } catch (e) {}
    }

    if (originalRecentChanges !== null) {
      await fs.writeFile(recentChangesPath, originalRecentChanges, 'utf-8');
    } else {
      try { await fs.unlink(recentChangesPath); } catch (e) {}
    }

    if (originalComparisons !== null) {
      await fs.writeFile(comparisonsPath, originalComparisons, 'utf-8');
    } else {
      try { await fs.unlink(comparisonsPath); } catch (e) {}
    }

    console.log('🧹 Restored original config and state files.');
  }
}

runTests();
