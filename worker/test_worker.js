// Worker판(worker/) 회귀 테스트. `agents` 패키지는 node:sqlite 기반 대역으로 바꾸고 fetch를 모킹한다.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { defineReliabilityTests } from '../test_support/reliabilityCases.js';
import { createFakeWorld } from '../test_support/fakeWorld.js';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'agents') return { url: new URL('../test_support/fakeAgents.js', import.meta.url).href, shortCircuit: true };
    if (specifier.endsWith('.json')) return { ...next(specifier, { ...context, importAttributes: { type: 'json' } }), importAttributes: { type: 'json' } };
    return next(specifier, context);
  },
});

const { default: worker, CouncilAgent } = await import('./src/index.js');
const { default: config } = await import('./src/config.js');

const world = createFakeWorld();
let env;
let agent;
let webhookBody;

globalThis.fetch = async (input, init) => {
  const url = new URL(input);
  if (url.pathname.endsWith('/setWebhook')) {
    webhookBody = JSON.parse(init.body);
    return Response.json({ ok: true });
  }
  if (url.hostname === 'api.telegram.org') {
    try { return Response.json(world.handleTelegram(JSON.parse(init.body))); }
    catch { return Response.json({ ok: false }, { status: 500 }); }
  }
  if (url.hostname === 'www.law.go.kr') return Response.json(world.handleLawApi(url.href, Object.fromEntries(url.searchParams)));
  throw new Error(`예상하지 못한 외부 호출: ${url.hostname}`);
};

beforeEach(() => {
  world.reset();
  env = {
    LAW_OC: 'test_oc', TELEGRAM_BOT_TOKEN: 'test_token', TELEGRAM_CHAT_ID: 'chat_a',
    TELEGRAM_WEBHOOK_SECRET: 'webhook-value', ADMIN_API_KEY: 'admin-value',
  };
  agent = new CouncilAgent({}, env);
  env.COUNCIL_AGENT = { agent };
  config.watchList = [];
  webhookBody = null;
});

defineReliabilityTests({
  test,
  world,
  setWatchList(watchList) { config.watchList = watchList; },
  setRecipients(ids) { env.TELEGRAM_CHAT_ID = ids.join(','); },
  setEnv(key, value) { env[key] = value; },
  run() { return agent.monitor(); },
  async seedLegacyState(state) { agent.importLegacyState({ state }); },
  async savedPromKey(itemKey, serial) {
    return agent.sql`SELECT prom_key FROM ordinance_state WHERE item_key = ${itemKey} AND ordinance_id = ${serial}`[0]?.prom_key;
  },
  async savedSnapshot(serial) {
    const row = agent.sql`SELECT snapshot FROM article_snapshots WHERE ordinance_id = ${serial}`[0];
    return row && JSON.parse(row.snapshot);
  },
});

const post = (path, headers = {}, body = {}) => worker.fetch(
  new Request(`https://worker.test${path}`, { method: 'POST', headers, body: JSON.stringify(body) }), env);

test('관리자 API는 ADMIN_API_KEY만 받고 웹훅 시크릿은 거부한다', async () => {
  assert.equal((await post('/admin/import', { 'x-admin-key': 'webhook-value' })).status, 403);
  assert.equal((await post('/admin/import', { 'x-admin-key': 'admin-value' })).status, 200);
});

test('ADMIN_API_KEY가 없거나 웹훅 시크릿과 같으면 관리자 API를 닫는다', async () => {
  delete env.ADMIN_API_KEY;
  assert.equal((await post('/admin/import', { 'x-admin-key': 'webhook-value' })).status, 403);
  assert.equal((await post('/admin/import')).status, 403);
  env.ADMIN_API_KEY = env.TELEGRAM_WEBHOOK_SECRET;
  assert.equal((await post('/admin/import', { 'x-admin-key': 'webhook-value' })).status, 403);
});

test('웹훅은 웹훅 시크릿만 받고, 등록할 때도 웹훅 시크릿을 보낸다', async () => {
  const header = 'x-telegram-bot-api-secret-token';
  assert.equal((await post('/telegram', { [header]: 'admin-value' })).status, 403);
  assert.equal((await post('/telegram', { [header]: 'webhook-value' })).status, 200);
  await post('/admin/set-webhook', { 'x-admin-key': 'admin-value' });
  assert.equal(webhookBody.secret_token, 'webhook-value');
});

test('로컬 새 형식 state.json(__meta 포함)을 이관하면 기준선과 발송 이력이 이어진다', async () => {
  config.watchList = [{ name: '항목', org: '1' }];
  agent.importLegacyState({ state: {
    항목: { 1: '20260101-1' },
    __meta: {
      baselines: { 항목: { at: '2026-01-01T00:00:00Z', scope: '["1","","","",""]' } },
      identities: { 항목: { 1: { ordinId: 'L1', nameKey: '' } } },
      deliveries: { '["chat_a","id:L1","20260202-2"]': new Date().toISOString() },
    },
  } });
  world.list['1'] = [world.ordinance({ serial: '9', no: '2', date: '20260202', ordinId: 'L1' })];
  await agent.monitor();
  assert.equal(world.sent.length, 0);
  assert.equal(agent.sql`SELECT COUNT(*) AS n FROM ordinance_state WHERE item_key = '__meta'`[0].n, 0);
});
