import { getAgentByName } from 'agents';
import { CouncilAgent } from './councilAgent.js';
import { GUIDE_HTML } from './guide.js';

export { CouncilAgent };

function getAgent(env) {
  // Single-tenant: one well-known agent instance holds all state.
  return getAgentByName(env.COUNCIL_AGENT, 'main');
}

function isAdmin(request, env) {
  if (!env.ADMIN_API_KEY) return false;
  if (env.ADMIN_API_KEY === env.TELEGRAM_WEBHOOK_SECRET) {
    console.error('[Admin] ADMIN_API_KEY must differ from TELEGRAM_WEBHOOK_SECRET; admin endpoints are disabled.');
    return false;
  }
  return request.headers.get('x-admin-key') === env.ADMIN_API_KEY;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Static explainer: how a change becomes a Telegram alert
    if ((url.pathname === '/how' || url.pathname === '/how/') && request.method === 'GET') {
      return new Response(GUIDE_HTML, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }

    // Status (no secrets exposed)
    if (url.pathname === '/' && request.method === 'GET') {
      const agent = await getAgent(env);
      return Response.json(await agent.getStatus());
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
      const result = await agent.handleTelegramUpdate(update);
      return Response.json({ ok: true, ...result });
    }

    // --- Admin endpoints (x-admin-key: ADMIN_API_KEY) ---

    // Trigger one monitoring pass manually (equivalent of `npm run once`)
    if (url.pathname === '/admin/run-monitor' && request.method === 'POST') {
      if (!isAdmin(request, env)) return new Response('forbidden', { status: 403 });
      const agent = await getAgent(env);
      return Response.json(await agent.monitor());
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

    return new Response('not found', { status: 404 });
  },

  // Hourly cron trigger (wrangler.jsonc "triggers.crons")
  async scheduled(event, env, ctx) {
    const agent = await getAgent(env);
    await agent.monitor();
  },
};
