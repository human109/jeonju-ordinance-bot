import fs from 'fs/promises';
import axios from 'axios';
import { startTelegramListener } from './src/telegramListener.js';

// Override env variables
process.env.LAW_OC = 'test_oc_key';
process.env.TELEGRAM_BOT_TOKEN = 'test_bot_token';

function updateWith(updateId, chatId, text) {
  return {
    update_id: updateId,
    message: {
      chat: { id: chatId, type: 'private', first_name: 'Tester' },
      text,
      date: Math.floor(Date.now() / 1000),
    },
  };
}

async function runSubscribeTest() {
  console.log('🧪 Starting Subscribe Feature Integration Test...');

  const configPath = 'config.json';
  const subscribersPath = 'subscribers.json';

  let originalConfig = null;
  let originalSubscribers = null;
  try { originalConfig = await fs.readFile(configPath, 'utf-8'); } catch (e) {}
  try { originalSubscribers = await fs.readFile(subscribersPath, 'utf-8'); } catch (e) {}

  try {
    // 1. Write mock config with two watchList items
    const testConfig = {
      watchList: [
        { name: "전북특별자치도 전체 조례", org: "6540000" },
        { name: "전주시 전체 조례", org: "6540000", query: "전주시" },
        { name: "창원시 전체 조례", region: "창원", org: "6480000", sborg: "5670000", optIn: true },
      ]
    };
    await fs.writeFile(configPath, JSON.stringify(testConfig, null, 2), 'utf-8');
    // 이전 버전에서 'all'을 구독한 사람: 기존 지역만 이어받아야 한다.
    await fs.writeFile(subscribersPath, JSON.stringify({ all: ['33333'] }), 'utf-8');

    // 2. Sequence of incoming Telegram messages to feed through getUpdates
    const chatA = 11111;
    const chatB = 22222;
    const incoming = [
      updateWith(30001, chatA, '/subscribe'),          // list, nothing subscribed yet
      updateWith(30002, chatA, '/subscribe 2'),         // subscribe chatA to item 2
      updateWith(30003, chatB, '/subscribe all'),        // subscribe chatB to everything
      updateWith(30004, chatA, '/subscribe 99'),         // invalid number
      updateWith(30005, chatA, '/unsubscribe 2'),        // unsubscribe chatA from item 2
      updateWith(30006, chatA, '/subscribe 창원'),       // subscribe by region name
    ];
    let cursor = 0;
    const sentMessages = [];

    axios.get = async (url) => {
      if (url.includes('getUpdates')) {
        if (cursor < incoming.length) {
          const update = incoming[cursor];
          cursor++;
          return { data: { result: [update] } };
        }
        console.log('[Test] Triggering graceful shutdown (SIGINT)...');
        process.emit('SIGINT');
        return { data: { result: [] } };
      }
      throw new Error(`Unexpected GET URL: ${url}`);
    };

    axios.post = async (url, body) => {
      if (url.includes('sendMessage')) {
        sentMessages.push(body);
        return { data: { ok: true } };
      }
      throw new Error(`Unexpected POST URL: ${url}`);
    };

    // 3. Start Listener
    await startTelegramListener('test_bot_token', 'test_oc_key');

    // 4. Verify responses
    console.log('\n--- Verifying Subscribe Responses ---');
    if (sentMessages.length !== 6) {
      throw new Error(`FAIL: Expected 6 reply messages, but got ${sentMessages.length}`);
    }

    if (!sentMessages[0].text.includes('1. 전북특별자치도 전체 조례') || !sentMessages[0].text.includes('2. 전주시 전체 조례')) {
      throw new Error(`FAIL: /subscribe menu missing expected items. Got: ${sentMessages[0].text}`);
    }
    console.log('PASS: Bare /subscribe shows the numbered watchList menu.');

    if (!sentMessages[1].text.includes("'전주시 전체 조례'") || !sentMessages[1].text.includes('구독')) {
      throw new Error(`FAIL: /subscribe 2 confirmation missing. Got: ${sentMessages[1].text}`);
    }
    console.log('PASS: /subscribe 2 confirms the subscription.');

    if (!sentMessages[2].text.includes('전체 항목')) {
      throw new Error(`FAIL: /subscribe all confirmation missing. Got: ${sentMessages[2].text}`);
    }
    console.log('PASS: /subscribe all confirms the all-items subscription.');

    if (!sentMessages[3].text.includes('올바른 번호')) {
      throw new Error(`FAIL: /subscribe 99 should reject an out-of-range number. Got: ${sentMessages[3].text}`);
    }
    console.log('PASS: Out-of-range subscribe number is rejected.');

    if (!sentMessages[4].text.includes("'전주시 전체 조례'") || !sentMessages[4].text.includes('해지')) {
      throw new Error(`FAIL: /unsubscribe 2 confirmation missing. Got: ${sentMessages[4].text}`);
    }
    console.log('PASS: /unsubscribe 2 confirms the cancellation.');

    // 5. Verify subscribers.json on disk
    const subscribersData = JSON.parse(await fs.readFile(subscribersPath, 'utf-8'));
    const chatAStr = String(chatA);
    const chatBStr = String(chatB);

    if ((subscribersData['전주시 전체 조례'] || []).includes(chatAStr)) {
      throw new Error('FAIL: chatA should have been removed from 전주시 전체 조례 after /unsubscribe.');
    }
    const itemNames = ['전북특별자치도 전체 조례', '전주시 전체 조례', '창원시 전체 조례'];
    if (!itemNames.every((name) => (subscribersData[name] || []).includes(chatBStr))) {
      throw new Error('FAIL: /subscribe all should subscribe chatB to every item.');
    }
    if (!(subscribersData['창원시 전체 조례'] || []).includes(chatAStr)) {
      throw new Error('FAIL: /subscribe 창원 should subscribe chatA to 창원시.');
    }
    const legacyItems = itemNames.filter((name) => (subscribersData[name] || []).includes('33333'));
    if (subscribersData.all || legacyItems.join() !== itemNames.slice(0, 2).join()) {
      throw new Error(`FAIL: legacy "all" subscriber should keep only the original regions. Got: ${legacyItems}`);
    }
    if ((subscribersData['전북특별자치도 전체 조례'] || []).includes(chatAStr)) {
      throw new Error('FAIL: invalid /subscribe 99 should not have modified any subscriber list.');
    }
    console.log('PASS: subscribers.json reflects subscribe/unsubscribe/all correctly.');

    console.log('\n🎉 SUBSCRIBE TEST PASSED SUCCESSFULLY! 🎉');

  } catch (error) {
    process.exitCode = 1;
    console.error('\n❌ Subscribe Test Failed:', error);
  } finally {
    if (originalConfig !== null) {
      await fs.writeFile(configPath, originalConfig, 'utf-8');
    } else {
      try { await fs.unlink(configPath); } catch (e) {}
    }
    if (originalSubscribers !== null) {
      await fs.writeFile(subscribersPath, originalSubscribers, 'utf-8');
    } else {
      try { await fs.unlink(subscribersPath); } catch (e) {}
    }
    try { await fs.unlink('.last_update_id'); } catch (e) {}
    console.log('🧹 Cleaned up configuration and state files.');
  }
}

runSubscribeTest();
