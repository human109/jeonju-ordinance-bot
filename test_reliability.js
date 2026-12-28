// 로컬판(src/) 알림 안정성 회귀 테스트. 임시 디렉터리에서 실행하며 axios를 모킹한다.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import axios from 'axios';
import { monitor } from './src/monitor.js';
import { openFileStore } from './src/fileStore.js';
import { defineReliabilityTests } from './test_support/reliabilityCases.js';
import { createFakeWorld } from './test_support/fakeWorld.js';

const world = createFakeWorld();
let config;

axios.get = async (url, cfg) => ({ data: world.handleLawApi(url, cfg.params) });
axios.post = async (url, body) => ({ data: world.handleTelegram(body) });

beforeEach(async () => {
  process.chdir(await fs.mkdtemp(path.join(os.tmpdir(), 'ordinance-test-')));
  process.env.LAW_OC = 'test_oc';
  process.env.TELEGRAM_BOT_TOKEN = 'test_token';
  process.env.TELEGRAM_CHAT_ID = 'chat_a';
  delete process.env.LIST_MAX_PAGES;
  delete process.env.ARTICLE_BACKFILL_LIMIT;
  delete process.env.MAX_EXTERNAL_REQUESTS;
  world.reset();
  config = { watchList: [] };
});

const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf-8'));

defineReliabilityTests({
  test,
  world,
  setWatchList(watchList) { config.watchList = watchList; },
  setRecipients(ids) { process.env.TELEGRAM_CHAT_ID = ids.join(','); },
  setEnv(key, value) { process.env[key] = value; },
  async run() {
    await fs.writeFile('config.json', JSON.stringify(config));
    return monitor();
  },
  async seedLegacyState(state) { await fs.writeFile('state.json', JSON.stringify(state)); },
  async seedSubscribers(subscribers) { await fs.writeFile('subscribers.json', JSON.stringify(subscribers)); },
  async savedPromKey(itemKey, serial) { return (await readJson('state.json'))[itemKey]?.[serial]; },
  async savedTitle(itemKey, serial) {
    const { title = '', promDate = '' } = (await readJson('state.json')).__meta.identities[itemKey][serial];
    return { title, promDate };
  },
  async clearTitles() {
    const state = await readJson('state.json');
    for (const records of Object.values(state.__meta.identities)) for (const record of Object.values(records)) delete record.title, delete record.promDate;
    await fs.writeFile('state.json', JSON.stringify(state));
  },
  async countRecordWrites(run) {
    const before = (await readJson('state.json')).__meta.identities;
    await run();
    const after = (await readJson('state.json')).__meta.identities;
    return Object.keys(after).filter((key) => JSON.stringify(after[key]) !== JSON.stringify(before[key])).length;
  },
  async savedSnapshot(serial) { return (await readJson('articles_state.json').catch(() => ({})))[serial]; },
  async savedChanges() { return Object.values(await readJson('recent_changes.json').catch(() => ({}))); },
  async savedComparisons() { return Object.values(await readJson('change_comparisons.json').catch(() => ({}))); },
});

test('로컬: 상태 파일의 __meta는 감시 항목 데이터와 섞이지 않는다', async () => {
  config.watchList = [{ name: '항목', org: '1' }];
  world.list['1'] = [world.ordinance({ serial: '1' })];
  await fs.writeFile('config.json', JSON.stringify(config));
  await monitor();
  const state = await readJson('state.json');
  assert.deepEqual(Object.keys(state).sort(), ['__meta', '항목']);
  assert.ok(state.__meta.baselines['항목'].at);
});

test('로컬: 기본 설정에서는 외부 요청 한도 없이 한 번에 기준선을 완료한다', async () => {
  config.watchList = [{ name: '항목', org: '1' }];
  world.list['1'] = Array.from({ length: 6000 }, (_, i) => world.ordinance({ serial: `s${i}` }));
  await fs.writeFile('config.json', JSON.stringify(config));
  const summary = await monitor();
  assert.deepEqual(summary.baselined, ['항목']);
  assert.equal(world.listCalls.length, 60);
});

test('로컬: 변경 기록이 상한을 넘으면 공포일자가 오래된 것부터 지운다', async () => {
  const store = await openFileStore('state.json', 'articles_state.json', 'recent_changes.json', 'change_comparisons.json');
  for (const kind of ['recent', 'amended']) {
    store.addChanges(kind, ['20260103', '20260101', '20260102'].map((promDate) => ({
      ordinanceKey: kind + promDate, promKey: `${promDate}-1`, promDate, kind, detectedAt: '2026-01-05T00:00:00Z',
    })));
  }
  const before = '2026-01-01T00:00:00Z';
  store.pruneChanges({ recent: { before, maxCount: 1 }, detected: { before, maxCount: 2 } });
  await store.flush();
  const saved = Object.values(await readJson('recent_changes.json'));
  assert.deepEqual(saved.map((c) => c.ordinanceKey).sort(), ['amended20260102', 'amended20260103', 'recent20260103']);
});

test('로컬판과 Worker판의 공용 모듈은 내용이 같다', async () => {
  for (const file of ['monitorCore.js', 'format.js', 'articleDiff.js', 'subscriptions.js']) {
    const read = (dir) => fs.readFile(new URL(`./${dir}/${file}`, import.meta.url), 'utf-8');
    assert.equal(await read('worker/src'), await read('src'), file);
  }
});
