import { getAgentByName } from 'agents';
import { CouncilAgent } from './councilAgent.js';
import { detailCache, listCache, minutesCache, searchCache, sitemapCache } from './cache.js';
import { renderAboutPage } from './guide.js';
import { respondGoneDraft } from './goneDrafts.js';
import { renderHomePage } from './home.js';
import { renderNotFoundPage } from './layout.js';
import { getDoc, getMeeting, getTalk, listMeetings, loadMeetings, minutesSkipReason, toTerms, KINDS } from './minutesSearch.js';
import { billMeetingsFor } from './minutesLinks.js';
import { renderDocPage, renderDocPanel, renderMeetingPage, renderMeetingPanel, renderMinutesListPage, renderMinutesSearchPage, renderMinutesUnavailablePage } from './minutesPage.js';
import ogImage from './ogImage.js';
import { parseChangeId, parseCursor, renderChangePage, renderChangePanel, renderRecentPage } from './recent.js';
import { ALL, MINUTES_REGIONS, REGIONS, resolveRegion } from './regions.js';
import { QUERY_ERRORS, RESULT_LIMIT, parseQuery } from './search.js';
import { MINUTES, ORDINANCE, minutesTabHref } from './searchNav.js';
import { MINUTES_IN_ALL, renderSearchPage } from './searchPage.js';
import { renderLlms, renderRobots, renderSitemap } from './seo.js';
import { SITE_URL } from './config.js';

export { CouncilAgent };

function getAgent(env) {
  // Single-tenant: one well-known agent instance holds all state.
  return getAgentByName(env.COUNCIL_AGENT, 'main');
}

/** 회의록 검색 전용 인스턴스. 검색이 몰려도 알림을 보내는 'main'이 밀리지 않게 나눈다. 저장하는 상태는 없다. */
function getMinutesAgent(env) {
  return getAgentByName(env.COUNCIL_AGENT, 'minutes');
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

/** 메인과 /recent, /search 계열의 성공 응답에만 붙인다. maxAge는 메모리 캐시의 남은 시간이라 둘을 합쳐도 5분을 넘지 않는다. */
const cacheControl = (maxAge) => ({ 'cache-control': `public, max-age=${maxAge}` });
const htmlType = { 'content-type': 'text/html; charset=utf-8' };
/** 카드 안에 펼칠 조각(?panel=1)은 혼자서는 페이지가 아니므로 색인하지 않는다. */
const panelHeaders = (url) => (url.searchParams.has('panel') ? { 'x-robots-tag': 'noindex' } : {});

/** 검색엔진과 공유 미리보기용 파일 (seo.js) */
const FILES = {
  '/robots.txt': () => new Response(renderRobots(), { headers: { 'content-type': 'text/plain; charset=utf-8', ...cacheControl(3600) } }),
  '/llms.txt': () => new Response(renderLlms(), { headers: { 'content-type': 'text/plain; charset=utf-8', ...cacheControl(3600) } }),
  '/og.png': () => new Response(Buffer.from(ogImage, 'base64'), { headers: { 'content-type': 'image/png', ...cacheControl(86400) } }),
  async '/sitemap.xml'(env) {
    try {
      const { value, maxAge } = await sitemapCache.get('sitemap', async () => {
        const [changes, { meetings }] = await Promise.all([(await getAgent(env)).getSitemapChanges(), loadMeetings(env.ASSETS)]);
        return renderSitemap({ changes, meetings, minutesRegions: MINUTES_REGIONS });
      });
      return new Response(value, { headers: { 'content-type': 'application/xml; charset=utf-8', ...cacheControl(maxAge) } });
    } catch (error) {
      console.error('[Sitemap]', error.message); // 일부만 주면 빠진 주소가 없어진 것으로 보인다. 나중에 다시 오게 한다.
      return new Response('unavailable', { status: 503 });
    }
  },
};

/** 최근 변경 목록 한 쪽. 메인은 /recent 첫 쪽과 같은 캐시를 쓴다. @param {Object} target resolveRegion() 결과 */
const loadRecent = (env, target, { after = null, whyOnly = false } = {}) => listCache.get(JSON.stringify([target.region, after, whyOnly]),
  async () => (await getAgent(env)).getRecentChanges({ ...target, after, whyOnly }));

/** 회의록 검색 한 쪽. 통합 검색과 회의록 탭이 결과를 함께 캐시한다. */
const findMinutes = (env, terms, { region, kind = null, page = 1 }) => minutesCache.get(JSON.stringify([region, kind, page, terms]),
  async () => (await getMinutesAgent(env)).searchMinutes(terms, { region, kind, page }));

/** 통합 검색에 넣을 회의록 결과. 찾지 못해도 조례는 보여줄 수 있게 던지지 않고 { unavailable }을 준다. */
async function findMinutesOrReason(env, tokens, region) {
  const terms = toTerms(tokens);
  const unavailable = minutesSkipReason(terms, region);
  if (unavailable) return { value: { unavailable }, maxAge: Infinity };
  try {
    return await findMinutes(env, terms, { region });
  } catch (error) {
    console.error('[Search] 회의록 검색 실패:', error.name); // 메시지에 검색어가 섞일 수 있어 종류만 남긴다
    return { value: { unavailable: 'error' }, maxAge: 0 };
  }
}

/** /api/search의 minutes. 앞의 몇 건만 준다. path는 이 사이트의 주소, url은 원문 회의록 */
function toMinutesApi(result, region) {
  if (result.unavailable) return result;
  const { total, isEstimate, counts, relatedTerms, items } = result;
  return {
    total, isEstimate, counts: counts[region], relatedTerms,
    items: items.slice(0, MINUTES_IN_ALL).map(({ id, meeting, isAgenda, title, speaker, snippet, result: decision, matchedTerms }) => ({
      kind: isAgenda ? 'agenda' : 'speech', region: meeting.region, date: meeting.date, session: meeting.session, committee: meeting.committee,
      ...(isAgenda ? { title, result: decision } : { speaker, snippet }), matchedTerms, path: `/minutes/${id}`, url: meeting.url,
    })),
  };
}

/**
 * 회의록 탭 (GET /minutes...). 해당하는 회의나 발언이 없으면 null (404)
 *  /minutes?region=전북|전주|완주&page=               회의 목록
 *  /minutes?q=검색어&region=&kind=agenda|speaker|speech&page=  검색
 *  /minutes/<회의 id>, /minutes/<회의 id>-<번호>        회의의 안건 목록, 안건이나 발언 하나 (?panel=1이면 카드 안에 펼칠 내용)
 *  안건 화면의 #talk은 논의 구역, #s<번호>는 그 발언(발언 주소와 같은 번호)이다.
 */
async function handleMinutes(url, env) {
  const html = (body, maxAge = 300) => new Response(body, { headers: { ...htmlType, ...panelHeaders(url), ...cacheControl(maxAge) } });
  const q = parseQuery(url.searchParams.get('q'));
  const terms = q.error ? [] : toTerms(q.tokens);
  const isPanel = url.searchParams.has('panel');
  const isReplaced = !isPanel && url.searchParams.has('replaced'); // 없어진 임시회의록 주소에서 옮겨 왔다 (goneDrafts.js)

  const [, id, n] = /^\/minutes(?:\/(\w+?)(?:-(\d{1,6}))?)?\/?$/.exec(url.pathname);
  if (id && n === undefined) {
    const found = await getMeeting(env.ASSETS, id);
    return found ? html((isPanel ? renderMeetingPanel : renderMeetingPage)(found, { isReplaced })) : respondGoneDraft(url, env.ASSETS, id);
  }
  if (id) {
    const doc = await getDoc(env.ASSETS, id, Number(n));
    if (!doc) return respondGoneDraft(url, env.ASSETS, id, n);
    const links = billMeetingsFor(doc);
    const talk = doc.isAgenda && !isPanel ? await getTalk(env.ASSETS, doc) : null;
    let ordinance = null;
    if (links) {
      // 조례 기록을 못 읽어도 회의록은 보여준다.
      ordinance = await (async () => (await getAgent(env)).findOrdinanceForBill(links.plenary))()
        .catch((error) => { console.error('[Minutes] 조례 연결 실패:', error.message); return null; });
    }
    return html((isPanel ? renderDocPanel : renderDocPage)(doc, { terms, query: q.error ? '' : q.text, links, ordinance, talk, isReplaced }));
  }

  const wanted = url.searchParams.get('region');
  const region = MINUTES_REGIONS.includes(wanted) ? wanted : ALL;
  const page = /^[1-9]\d{0,4}$/.test(url.searchParams.get('page') ?? '') ? Number(url.searchParams.get('page')) : 1;
  if (q.error === 'empty') return html(renderMinutesListPage({ region, page, ...await listMeetings(env.ASSETS, { region, page }) }));
  const error = q.error ?? (terms.length === 0 ? 'short' : null);
  if (error) return new Response(renderMinutesSearchPage({ q: q.text, region, error }), { headers: htmlType });
  const kind = Object.hasOwn(KINDS, url.searchParams.get('kind') ?? '') ? url.searchParams.get('kind') : null;
  const { value: result, maxAge } = await findMinutes(env, terms, { region, kind, page });
  return html(renderMinutesSearchPage({ q: q.text, region, kind, page, result }), maxAge);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 예전 workers.dev 주소로 홍보한 링크는 정식 주소로 옮긴다. 웹훅과 관리자 호출은 그대로 받는다.
    if (url.hostname === 'jeonju-ordinance-agent.human109.workers.dev'
      && (request.method === 'GET' || request.method === 'HEAD')
      && url.pathname !== '/telegram' && !url.pathname.startsWith('/admin/')) {
      return Response.redirect(`${SITE_URL}${url.pathname}${url.search}`, 301);
    }

    // 메인. 기록을 못 읽어도 검색과 안내는 보여주고, 그 화면은 캐시하지 않는다.
    if (url.pathname === '/' && request.method === 'GET') {
      try {
        const { value: recent, maxAge } = await loadRecent(env, resolveRegion(''));
        return new Response(renderHomePage({ recent }), { headers: { ...htmlType, ...cacheControl(maxAge) } });
      } catch (error) {
        console.error('[Home]', error.message);
        return new Response(renderHomePage(), { headers: htmlType });
      }
    }

    // 소개
    if (/^\/about\/?$/.test(url.pathname) && request.method === 'GET') {
      return new Response(renderAboutPage(), { headers: htmlType });
    }

    if (request.method === 'GET' && Object.hasOwn(FILES, url.pathname)) return FILES[url.pathname](env);

    // 설명 페이지의 예전 주소. 이미 공유된 링크가 깨지지 않게 한다.
    if ((url.pathname === '/how' || url.pathname === '/how/') && request.method === 'GET') {
      return Response.redirect(`${url.origin}/about`, 301);
    }

    // 최근 변경된 조례 (?region=전북|전주|완주, 없으면 전체. ?why=1이면 이유 요약이 있는 것만. ?cursor=는 앞 페이지의 nextCursor)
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
      const { value: list, maxAge } = await loadRecent(env, target, { after, whyOnly });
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
      if (item) return new Response(render(item), { headers: { ...htmlType, ...panelHeaders(url), ...headers } });
    }

    // 통합 검색 (?q=검색어&region=지역&type=ordinance). type이 없으면 조례와 회의록을 함께 찾고, type=minutes는 회의록 탭으로 보낸다.
    const searchMatch = /^\/(api\/)?search\/?$/.exec(url.pathname);
    if (searchMatch && request.method === 'GET') {
      const [, isApi] = searchMatch;
      const { text, tokens, error } = parseQuery(url.searchParams.get('q'));
      const target = resolveRegion(url.searchParams.get('region'));
      if (isApi && error) return Response.json({ error: QUERY_ERRORS[error] }, { status: 400 });
      const regions = REGIONS.map(({ name }) => name);
      if (isApi && !target) return Response.json({ error: 'unknown region', regions }, { status: 400 });
      const { region } = target ?? resolveRegion('');
      const wanted = url.searchParams.get('type');
      if (isApi && wanted && wanted !== ORDINANCE) return Response.json({ error: 'unknown type', types: [ORDINANCE] }, { status: 400 });
      if (wanted === MINUTES) return Response.redirect(`${url.origin}${minutesTabHref(text, region)}`, 302);
      const type = wanted === ORDINANCE ? ORDINANCE : null;
      if (error) return new Response(renderSearchPage({ q: text, region, type, error }), { headers: htmlType });
      const [ordinances, found] = await Promise.all([
        searchCache.get(JSON.stringify([region, tokens]), async () => (await getAgent(env)).searchOrdinances({ tokens, region })),
        type ? null : findMinutesOrReason(env, tokens, region),
      ]);
      const { value: result } = ordinances;
      const maxAge = Math.min(ordinances.maxAge, found?.maxAge ?? Infinity);
      const headers = maxAge > 0 ? cacheControl(maxAge) : {}; // 회의록을 못 읽은 화면은 캐시하지 않는다
      if (isApi) return Response.json({ query: text, region, regions, limit: RESULT_LIMIT, ...result, ...(found && { minutes: toMinutesApi(found.value, region) }) }, { headers });
      return new Response(renderSearchPage({ q: text, region, type, result, minutes: found?.value }), { headers: { ...htmlType, ...headers } });
    }

    // 회의록 목록, 검색, 안건·발언
    if (/^\/minutes(\/\w+(-\d{1,6})?)?\/?$/.test(url.pathname) && request.method === 'GET') {
      try {
        const res = await handleMinutes(url, env);
        if (res) return res;
      } catch (error) {
        console.error('[Minutes]', error.message);
        return new Response(url.searchParams.has('panel') ? 'unavailable' : renderMinutesUnavailablePage(), { status: 503, headers: htmlType });
      }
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
      const result = await agent.handleTelegramUpdate(update, { origin: SITE_URL });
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

    // 추적 중인 조례 목록 (읽기 전용). 구독자와 채팅 정보는 없다.
    if (url.pathname === '/admin/tracked' && request.method === 'GET') {
      if (!isAdmin(request, env)) return new Response('forbidden', { status: 403 });
      const agent = await getAgent(env);
      return Response.json(await agent.exportTracked());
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
      const target = `${SITE_URL}/telegram`;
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
