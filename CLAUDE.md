# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Node.js bot (ES modules) that polls the 법제처(Ministry of Government Legislation) Open API for ordinance (자치법규/조례) changes in configured municipalities and pushes Telegram notifications when one is newly enacted or amended, including a summary of which articles (조문) actually changed. It also runs a Telegram long-polling listener so users can run `/search`, `/subscribe`, and `/unsubscribe` interactively. Single-tenant, no build step, no database — state lives in local JSON files.

## Commands

```bash
npm install                # install deps
npm run once                # run one monitoring pass and exit (safe to use for manual testing)
npm start                  # run continuously: cron scheduler + Telegram listener together
npm run chatid              # print Telegram chat_id(s) seen in recent bot updates (for .env setup)
node test_diff.js            # ad-hoc integration script for the diff/notification logic (mocks axios, not a real test runner)
node test_search.js           # ad-hoc integration script for the /search listener flow (mocks axios)
node test_subscribe.js         # ad-hoc integration script for the /subscribe /unsubscribe listener flow (mocks axios)
```

There is no test framework (no `npm test`) — the `test_*.js` scripts are standalone scripts that monkey-patch `axios.get`/`axios.post` and temporarily overwrite `config.json`/`state.json`/`subscribers.json`, restoring the originals in a `finally` block. Run them directly with `node`.

There is no linter or build step configured.

## Required local setup

- `.env` (copy from `.env.example`): `LAW_OC` (법제처 API key), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (comma-separated for multiple default recipients), `CRON_SCHEDULE` (cron expression, default hourly).
- `config.json` (copy from `config.example.json`): `watchList` array of `{ name, org, sborg?, query?, knd?, display?, chatIds? }` — see README.md for field meanings and municipality codes. Per-item `chatIds` overrides the `.env` default recipients for that watch item (used to route different watch items to different chats/groups).
- The 법제처 Open API requires the calling server's IP/domain to be pre-registered against the API key; calls from an unregistered IP return `{"result": "사용자 정보 검증에 실패하였습니다.", ...}` instead of data.

## Architecture

Two long-running concerns share one process (`src/index.js`), started together by `npm start`:

1. **Scheduler** (`node-cron`, interval from `CRON_SCHEDULE`) — calls `monitor()` each tick.
2. **Telegram listener** (`src/telegramListener.js`) — an independent `while` loop using Telegram's `getUpdates` long polling, handling `/search`/`/검색`, `/subscribe`/`/구독`, and `/unsubscribe`/`/구독취소` commands. Its own consumed-update offset is persisted to `.last_update_id` so a restart doesn't reprocess old messages.

`npm run once` runs only `monitor()` a single time and exits; the listener is not started in that path.

### `monitor()` flow (src/index.js)
1. Read `config.json` → `watchList`.
2. Load `state.json`, `articles_state.json`, and `subscribers.json` via `src/store.js`. **If `state.json` doesn't exist, `loadState` returns `null` and this is treated as the initial run**: all currently-fetched ordinances are recorded as a baseline but no Telegram messages are sent. This exists specifically to avoid a flood of "new" notifications for every pre-existing ordinance the first time the bot runs. To force a full re-announce of everything currently live, set `state.json` to `{}` (file exists, but has no per-item data) rather than deleting it.
3. Per watch-list entry, fetch ordinances via `fetchOrdinanceList` (src/lawApi.js) and compare each one's `promDate-promNo` string against the previously stored value for that ordinance's `id`. A missing or changed value means "new/amended".
4. For each detected change, `fetchOrdinanceDetail` pulls the full article (조문) text for that ordinance, and `src/articleDiff.js`'s `diffArticles()` compares it against the last saved snapshot in `articles_state.json` (word-level diff via the `diff` package) to build a "변경된 조문" (changed articles) summary appended to the Telegram message. The first time an ordinance is seen, only the snapshot is saved — no detail diff is shown.
5. Recipients for each alert are the union of: the watch item's `chatIds` (or `.env`'s default `TELEGRAM_CHAT_ID` list if the item has none), plus any chat IDs subscribed to that item or to `all` in `subscribers.json`. Alerts are grouped by destination chat ID so each chat gets its own batch of messages.
6. Persist `state.json` and `articles_state.json` atomically (write to `<file>.tmp`, then `fs.rename` over the target) so a crash mid-write can't corrupt the store. `subscribers.json` is read-only from `monitor()`'s perspective — it's written only by the listener's `/subscribe` handling.
7. Send queued alerts sequentially per chat via `sendTelegramMessagesSequentially` with a 200ms delay between sends to stay under Telegram's rate limit.

### `src/lawApi.js` — API integration quirks worth knowing before touching this file
- Uses `target=ordin` (자치법규 목록 조회) for `fetchOrdinanceList`/`searchOrdinanceList`, and `target=ordin` with `MST=<id>` against `lawService.do` for `fetchOrdinanceDetail` (fetches full 조문 text). A related but incompatible endpoint, `target=lnkOrd`, does *not* support `org`/`sborg`/`knd`/`search` filters — do not switch to it for anything municipality-scoped (see API_ANALYSIS.md for the full parameter comparison).
- The Law API's JSON response shape is inconsistent/undocumented-in-practice, so `cleanOrdinanceData`'s `pick()` helper checks multiple candidate key names (Korean field names like `자치법규일련번호`/`공포일자`/`지자체기관명` and English fallbacks). `fetchOrdinanceList` also auto-detects the response root key and the results array key by shape (looks for an object with `totalCnt`, then the first array-valued field, falling back to single-object detection when `totalCnt === 1`) rather than assuming a fixed path, because the root key name has been observed to vary.
- All errors (timeout, malformed response, non-zero result code) are caught and logged, returning `[]` rather than throwing, so a bad API call never crashes the scheduler or the listener.
- `searchOrdinanceList` (used by the `/search` listener command) queries each configured `watchList` target individually with a larger-than-`limit` page size, merges, sorts by `promDate` descending, deduplicates by ordinance `id`, then trims to `limit` — because fetching only `limit` results per target before merging can hide relevant matches. If `watchList` is empty it searches nationwide instead.

### `src/articleDiff.js`
- `toSnapshot(articles)` converts a `fetchOrdinanceDetail()` array into a `{ [조문번호]: { title, content } }` snapshot for storage in `articles_state.json`.
- `diffArticles(previous, current)` compares two snapshots and returns `{ no, title, type: '신설'|'개정'|'삭제', preview }` entries; `previous === undefined` (ordinance never seen before) yields `[]` so no diff is shown on first sight. Word-level previews for `개정` (amended) articles use `{+added+}`/`[-removed-]` markers, which `src/index.js`'s `formatArticlePreviewHtml` renders as Telegram `<b>`/`<s>` tags.

### `src/telegramListener.js` — command routing
- Regexes match `/search`/`/검색`, `/subscribe`/`/구독`, `/unsubscribe`/`/구독취소` (with optional `@botname` suffix and optional argument).
- `/subscribe` or `/unsubscribe` with no argument shows a numbered menu of `watchList` items (✅ marks ones the requesting chat is already subscribed to). An argument is either a 1-based index into `watchList` or `all`/`전체`. Subscriptions are stored in `subscribers.json` as `{ [itemKey or 'all']: [chatId, ...] }`, where `itemKey` is the watch item's `name` (or `watch_<index>` if unnamed) — the same key `monitor()` uses in `state.json`.

### Other modules
- `src/store.js` — `loadState`/`saveState` against a JSON file path; `null` return from `loadState` is the sentinel meaning "no state file yet," relied on by the initial-run check in `index.js`. Used for `state.json`, `articles_state.json`, and `subscribers.json` alike.
- `src/telegram.js` — `sendTelegramMessage` (single) and `sendTelegramMessagesSequentially` (rate-limited batch send, HTML parse mode).
- `src/getChatId.js` — one-off CLI script that reads recent `getUpdates` output and prints candidate chat IDs for `.env`.

## Council meeting minutes archive (`scripts/scrapeMinutes.mjs`)

Separate from the ordinance-monitoring bot: a local-only scraper that converts 전주시의회 회의록(meeting transcript) pages from council.jeonju.go.kr into Markdown files under `minutes/제<대수>대/제<회기>회/`, one file per committee/차수, for offline analysis (search, summarization, etc.). Not wired into the Telegram bot or `worker/` — it just archives text.

```bash
node scripts/scrapeMinutes.mjs [--daesu=13] <회기번호...>   # e.g. node scripts/scrapeMinutes.mjs 432 433
```

- Runs locally only, same constraint as `worker/scripts/scrapeMembers.mjs` — council.jeonju.go.kr blocks non-Korean egress IPs (see `worker/README.md`), so this can't run from Cloudflare Workers.
- **Discovery**: `simple1.html?daesu=X&th=<회기번호>&tag=lcha` returns a fancytree (`<ul class="ui-fancytree-source">`) with that session's committees, 차수(session-instance)/date, and each meeting's `hfile` id fully expanded; other sessions in the same response stay collapsed with no `hfile`, so no additional scoping is needed once that URL shape is used. `parseTree()` walks the tree HTML in document order tracking the "current committee" (a bare-text `<li class='folder'>NAME<ul>` header, distinguishable by regex from every other `folder` li which starts with an `<a>`).
- **Transcript pages**: `/CLRecords/Retrieval2/index.php?hfile=<id>.html&daesu=<daesu>` (no session/auth needed) returns the full transcript as templated HTML — `renderMarkdown()`/`bodyToMarkdown()` convert it via targeted regex replacements (agenda-anchor headings → `###`, speaker role `<strong>○...</strong>` → bold, `<div class='L'|'R'>` → paragraph/italic-note lines, attendee/official/signer `<ul>` lists → markdown lists, `javascript:download_appendix('CODE')` refs → a direct `prg.downloadappendix.php?f_filename=CODE` URL) followed by a generic tag-strip/entity-decode pass — same regex-based approach as `worker/scripts/scrapeFiveMinuteSpeeches.mjs`, not an HTML parser library, since the page is consistently templated.
- Each output file has YAML frontmatter (daesu/session/committee/cha/date/hfile/sourceUrl) for downstream tooling to key off of, followed by the 의사일정/부의된(심사된) 안건 lists and the full transcript body.
- Appendix *attachments themselves* (PDF/HWP behind `prg.downloadappendix.php`) are not downloaded — only their titles and direct URLs are recorded in the Markdown.
- Re-run manually per session as new 회기 are held; there's no scheduler wired up for this (unlike the ordinance bot's cron).

## Reference docs in this repo

- `README.md` — Korean setup walkthrough (API key registration, bot creation, config fields, `/subscribe` usage).
- `ARCHITECTURE.md` — sequence diagram and detailed rationale for the initial-run shield, atomic state writes, and Telegram rate-limit handling.
- `API_ANALYSIS.md` — full parameter/field reference for the 법제처 Open API's `ordin` and `lnkOrd` endpoints, including municipality codes and `knd`/`rrClsCd` code tables; also documents bugs found in earlier code versions (already fixed in current `src/lawApi.js`).
- `CLIK_API.md` — 국회도서관 지방의정포털(CLIK) Open API reference (의안/회의록/의원정보 endpoints, params, response fields, 전주시의회 `rasmblyId=063013`); covers bill-proposer and meeting-minutes data that `src/lawApi.js` cannot provide (law.go.kr only has enacted-ordinance text, not proposal/process metadata). Includes a documented caveat: the demo key's `rasmblyId` filter did not behave as documented in live testing — re-verify with a real issued key before building on it. Not yet integrated into `worker/`.
- `FEATURE_SEARCH.md` — original spec for the `/search` Telegram feature.
- `INNOVATION.md` / `PROJECT_PLAN.md` — planning/ideation documents (PM-style feature proposals and an original WBS); useful for background on *why* a feature exists, but treat as historical/aspirational rather than a description of current behavior — cross-check against source before relying on them.
