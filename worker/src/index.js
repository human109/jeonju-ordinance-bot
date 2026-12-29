import { getAgentByName } from 'agents';
import { CouncilAgent } from './councilAgent.js';
import { detailCache, listCache, searchCache } from './cache.js';
import { renderHomePage } from './guide.js';
import { renderNotFoundPage } from './layout.js';
import { parseChangeId, parseCursor, renderChangePage, renderChangePanel, renderRecentPage } from './recent.js';
import { REGIONS, resolveRegion } from './regions.js';
import { RESULT_LIMIT, parseQuery } from './search.js';
import { QUERY_ERRORS, renderSearchPage } from './searchPage.js';

export { CouncilAgent };

function getAgent(env) {
  // Single-tenant: one well-known agent instance holds all state.
  return getAgentByName(env.COUNCIL_AGENT, 'main');
}

/** ADMIN_API_KEY(또는 기존 ADMIN_KEY)가 있으면 그 값만, 없으면 웹훅 시크릿을 관리자 키로 받는다. */
function isAdmin(request, env) {
  const adminKey = env.ADMIN_API_KEY || env.ADMIN_KEY || env.TELEGRAM_WEBHOOK_SECRET;
  if (!adminKey) return false;
  if (adminKey === env.TELEGRAM_WEBHOOK_SECRET) {
    console.warn('[Admin] 관리자 키로 웹훅 시크릿을 함께 쓰고 있습니다. 별도의 ADMIN_API_KEY 설정을 권장합니다.');
  }
  return request.headers.get('x-admin-key') === adminKey;
}

/** /recent와 /search 계열의 성공 응답에만 붙인다. maxAge는 메모리 캐시의 남은 시간이라 둘을 합쳐도 5분을 넘지 않는다. */
const cacheControl = (maxAge) => ({ 'cache-control': `public, max-age=${maxAge}` });
const htmlType = { 'content-type': 'text/html; charset=utf-8' };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 소개
    if (url.pathname === '/' && request.method === 'GET') {
      return new Response(renderHomePage(), { headers: htmlType });
    }

    // 설명 페이지의 예전 주소. 이미 공유된 링크가 깨지지 않게 한다.
    if ((url.pathname === '/how' || url.pathname === '/how/') && request.method === 'GET') {
      return Response.redirect(`${url.origin}/`, 301);
    }

    // 최근 변경된 조례 (?region=전북|전주|경남|창원|완주, 없으면 전체. ?why=1이면 "왜 바뀌었나"가 있는 것만. ?cursor=는 앞 페이지의 nextCursor)
    if (/^\/(api\/)?recent\/?$/.test(url.pathname) && request.method === 'GET') {
      const isApi = url.pathname.startsWith('/api/');
      const regions = REGIONS.map(({ name }) => name);
      let target = resolveRegion(url.searchParams.get('region'));
      if (!target && isApi) return Response.json({ error: 'unknown region', regions }, { status: 400 });
      target ??= resolveRegion('');
      const cursor = url.searchParams.get('cursor');
      const after = cursor ? parseCursor(cursor) : null;
      if (cursor && !after && isApi) return Response.json({ error: 'invalid cursor' }, { status: 400 });
      const whyOnly = url.searchParams.get('why') === '1';
      const { value: list, maxAge } = await listCache.get(JSON.stringify([target.region, after, whyOnly]),
        async () => (await getAgent(env)).getRecentChanges({ ...target, after, whyOnly }));
      const headers = cacheControl(maxAge);
      if (isApi) return Response.json({ region: target.region, regions, ...list }, { headers });
      return new Response(renderRecentPage({ region: target.region, whyOnly, isFirst: !after, ...list }), { headers: { ...htmlType, ...headers } });
    }

    // 변경 한 건의 상세. id는 /api/recent 목록의 id. ?panel=1이면 목록의 카드 안에 펼칠 내용만 준다.
    const detailMatch = /^\/(api\/)?recent\/([\w-]+)$/.exec(url.pathname);
    if (detailMatch && request.method === 'GET') {
      const key = parseChangeId(detailMatch[2]);
      const { value: item, maxAge } = key
        ? await detailCache.get(JSON.stringify([key.ordinanceKey, key.promKey]), async () => (await getAgent(env)).getRecentChange(key))
        : { value: null };
      const headers = cacheControl(maxAge);
      if (detailMatch[1]) return item ? Response.json(item, { headers }) : Response.json({ error: 'not found' }, { status: 404 });
      const render = url.searchParams.has('panel') ? renderChangePanel : renderChangePage;
      if (item) return new Response(render(item), { headers: { ...htmlType, ...headers } });
    }

    // 조례명 검색 (?q=검색어&region=지역)
    const searchMatch = /^\/(api\/)?search\/?$/.exec(url.pathname);
    if (searchMatch && request.method === 'GET') {
      const [, isApi] = searchMatch;
      const { text, tokens, error } = parseQuery(url.searchParams.get('q'));
      const target = resolveRegion(url.searchParams.get('region'));
      if (isApi && error) return Response.json({ error: QUERY_ERRORS[error] }, { status: 400 });
      const regions = REGIONS.map(({ name }) => name);
      if (isApi && !target) return Response.json({ error: 'unknown region', regions }, { status: 400 });
      const { region } = target ?? resolveRegion('');
      if (error) return new Response(renderSearchPage({ q: text, region, error }), { headers: htmlType });
      const { value: result, maxAge } = await searchCache.get(JSON.stringify([region, tokens]),
        async () => (await getAgent(env)).searchOrdinances({ tokens, region }));
      const headers = cacheControl(maxAge);
      if (isApi) return Response.json({ query: text, region, regions, limit: RESULT_LIMIT, ...result }, { headers });
      return new Response(renderSearchPage({ q: text, region, result }), { headers: { ...htmlType, ...headers } });
    }

    // Status (no secrets exposed)
    if (url.pathname === '/status' && request.method === 'GET') {
      const agent = await getAgent(env);
      return Response.json(await agent.getStatus(), { headers: { 'cache-control': 'no-store' } });
    }

    // Telegram webhook (replaces the legacy getUpdates long-polling listener).
    // Telegram echoes back the secret_token we register via setWebhook.
    if (url.pathname === '/telegram' && request.method === 'POST') {
      const secret = request.headers.get('x-telegram-bot-api-secret-token');
      if (!env.TELEGRAM_WEBHOOK_SECRET || secret !== env.TELEGRAM_WEBHOOK_SECRET) {
        return new Response('forbidden', { status: 403 });
      }
      const update = await request.json().catch(() => null);
      if (!update) return new Response('bad request', { status: 400 });
      const agent = await getAgent(env);
      const result = await agent.handleTelegramUpdate(update, { origin: url.origin });
      return Response.json({ ok: true, ...result });
    }

    // --- Admin endpoints (x-admin-key: ADMIN_API_KEY, 없으면 TELEGRAM_WEBHOOK_SECRET) ---

    // Trigger one monitoring pass manually (equivalent of `npm run once`)
    if (url.pathname === '/admin/run-monitor' && request.method === 'POST') {
      if (!isAdmin(request, env)) return new Response('forbidden', { status: 403 });
      const agent = await getAgent(env);
      return Response.json(await agent.monitor());
    }

    // 밀린 알림(대기열)을 보내지 않고 확정하면서 모니터링을 1회 실행한다. 변경 기록은 /recent에 남는다. 되돌릴 수 없다.
    if (url.pathname === '/admin/skip-pending' && request.method === 'POST') {
      if (!isAdmin(request, env)) return new Response('forbidden', { status: 403 });
      const agent = await getAgent(env);
      return Response.json(await agent.monitor({ skipPending: true }));
    }

    // Import legacy state.json / articles_state.json / subscribers.json
    // Body: { state?, articlesState?, subscribers? }
    if (url.pathname === '/admin/import' && request.method === 'POST') {
      if (!isAdmin(request, env)) return new Response('forbidden', { status: 403 });
      const payload = await request.json().catch(() => null);
      if (!payload) return new Response('bad request', { status: 400 });
      const agent = await getAgent(env);
      return Response.json(await agent.importLegacyState(payload));
    }

    // Register this worker's /telegram route as the bot's webhook.
    // Call once after deploying to the real account (not meaningful on localhost).
    if (url.pathname === '/admin/set-webhook' && request.method === 'POST') {
      if (!isAdmin(request, env)) return new Response('forbidden', { status: 403 });
      const target = `${url.origin}/telegram`;
      const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setWebhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: target, secret_token: env.TELEGRAM_WEBHOOK_SECRET }),
      });
      return Response.json({ webhookUrl: target, telegram: await res.json().catch(() => null) });
    }

    // 사람이 주소로 여는 페이지에만 안내를 준다. API, 카드 안에 넣을 내용(?panel=1), GET이 아닌 요청은 글자만 준다.
    if (request.method === 'GET' && !url.pathname.startsWith('/api/') && !url.searchParams.has('panel')) {
      return new Response(renderNotFoundPage(), { status: 404, headers: htmlType });
    }
    return new Response('not found', { status: 404 });
  },

  // Hourly cron trigger (wrangler.jsonc "triggers.crons")
  async scheduled(event, env, ctx) {
    const agent = await getAgent(env);
    await agent.monitor();
  },
};
