import fs from 'fs/promises';
import axios from 'axios';
import path from 'path';
import { startTelegramListener } from './src/telegramListener.js';

// Override env variables
process.env.LAW_OC = 'test_oc_key';
process.env.TELEGRAM_BOT_TOKEN = 'test_bot_token';

async function runSearchTest() {
  console.log('🧪 Starting Search Feature Integration Test...');

  const configPath = 'config.json';
  
  // Save original config to restore later
  let originalConfig = null;
  try {
    originalConfig = await fs.readFile(configPath, 'utf-8');
  } catch (e) {}

  try {
    // 1. Write mock config
    const testConfig = {
      watchList: [
        {
          name: "전주시",
          org: "6450000",
          sborg: "4660000"
        }
      ]
    };
    await fs.writeFile(configPath, JSON.stringify(testConfig, null, 2), 'utf-8');

    // 2. Set up mocks
    let updatesCalled = 0;
    const sentMessages = [];

    axios.get = async (url, config) => {
      // Mock getUpdates
      if (url.includes('getUpdates')) {
        updatesCalled++;
        if (updatesCalled === 1) {
          // Return one search update
          return {
            data: {
              result: [
                {
                  update_id: 20001,
                  message: {
                    chat: { id: 98765, type: 'private', first_name: 'Tester' },
                    text: '/search 청소년',
                    date: Math.floor(Date.now() / 1000)
                  }
                }
              ]
            }
          };
        } else {
          // Send SIGINT to stop the listener loop
          console.log('[Test] Triggering graceful shutdown (SIGINT)...');
          process.emit('SIGINT');
          return { data: { result: [] } };
        }
      }
      
      // Mock Law API Search
      if (url.includes('lawSearch.do')) {
        console.log(`[Mock Law API GET] Querying for: ${config?.params?.query}`);
        return {
          data: {
            OrdinanceSearch: {
              Result: { Code: '1', Msg: 'Success' },
              totalCnt: '1',
              ordin: [
                {
                  자치법규일련번호: '5001',
                  자치법규명: '전주시 청소년 보호 조례',
                  공포일자: '20260601',
                  공포번호: '제45호',
                  지자체명: '전주시',
                  법령종류명: '조례',
                  자치법규상세링크: '/DRF/lawService.do?OC=test_oc_key&target=ordin&MST=5001&type=HTML'
                }
              ]
            }
          }
        };
      }

      throw new Error(`Unexpected GET URL: ${url}`);
    };

    axios.post = async (url, body) => {
      if (url.includes('sendMessage')) {
        console.log(`[Mock Telegram POST] Message sent to chat ${body.chat_id}`);
        sentMessages.push(body);
        return { data: { ok: true } };
      }
      throw new Error(`Unexpected POST URL: ${url}`);
    };

    // 3. Start Listener
    const logLines = [];
    const originalLog = console.log;
    console.log = (...args) => { logLines.push(args.join(' ')); originalLog(...args); };
    try {
      await startTelegramListener('test_bot_token', 'test_oc_key');
    } finally {
      console.log = originalLog;
    }
    if (logLines.some((line) => line.includes('98765') && line.includes('청소년'))) {
      throw new Error('FAIL: The search term is logged together with the chat ID!');
    }

    // 4. Verify results
    console.log('\n--- Verifying Search Results ---');
    if (sentMessages.length !== 1) {
      throw new Error(`FAIL: Expected 1 response message, but got ${sentMessages.length}`);
    }

    const response = sentMessages[0];
    if (response.chat_id !== 98765) {
      throw new Error(`FAIL: Sent to wrong chat ID: ${response.chat_id}`);
    }

    if (!response.text.includes('전주시 청소년 보호 조례')) {
      throw new Error(`FAIL: Response text does not contain search results! Text: ${response.text}`);
    }
    
    if (!response.text.includes('국가법령정보센터에서 확인하기')) {
      throw new Error('FAIL: Link text is missing or wrong format!');
    }

    if (/OC=|test_oc_key/.test(response.text)) {
      throw new Error('FAIL: Link exposes the API key (OC)!');
    }

    if (!response.text.includes('href="https://www.law.go.kr/LSW/ordinInfoP.do?ordinSeq=5001"')) {
      throw new Error('FAIL: Link does not use the public serial-number URL!');
    }

    console.log('PASS: Search request was parsed, queries made, and formatting done correctly.');
    console.log('Response content:\n', response.text);

    console.log('\n🎉 SEARCH TEST PASSED SUCCESSFULLY! 🎉');

  } catch (error) {
    process.exitCode = 1;
    console.error('\n❌ Search Test Failed:', error);
  } finally {
    // Restore config
    if (originalConfig !== null) {
      await fs.writeFile(configPath, originalConfig, 'utf-8');
    } else {
      try { await fs.unlink(configPath); } catch (e) {}
    }
    // Delete .last_update_id created during test
    try {
      await fs.unlink('.last_update_id');
    } catch (e) {}
    console.log('🧹 Cleaned up configuration and state files.');
  }
}

runSearchTest();
