# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Node.js bot (ES modules) that polls the 법제처(Ministry of Government Legislation) Open API for ordinance (자치법규/조례) changes in configured municipalities and pushes Telegram notifications when one is newly enacted or amended, including a summary of which articles (조문) actually changed. It also runs a Telegram long-polling listener so users can run `/search`, `/subscribe`, and `/unsubscribe` interactively. Single-tenant, no build step, no database — state lives in local JSON files.

## Commands

```bash
npm install                # install deps
npm run once                # run one monitoring pass and exit (safe to use for manual testing)
npm start                  # run continuously: cron scheduler + Telegram listener together
npm run minutes:build       # rebuild bills.json and the /minutes tab data from minutes/ (no network)
npm run chatid              # print Telegram chat_id(s) seen in recent bot updates (for .env setup)
node test_diff.js            # ad-hoc integration script for the diff/notification logic (mocks axios, not a real test runner)
node test_search.js           # ad-hoc integration script for the /search listener flow (mocks axios)
node test_subscribe.js         # ad-hoc integration script for the /subscribe /unsubscribe listener flow (mocks axios)
```

`npm test` runs everything (Node 22.15+): the three standalone `test_*.js` scripts above (they monkey-patch `axios`, temporarily overwrite `config.json`/`state.json`/`subscribers.json` in the cwd, and exit non-zero on failure), plus `node --test` suites `test_reliability.js` (local) `worker/test_worker.js` (Worker, with `agents` stubbed) `worker/test_recent.js` (`/recent` regions, cards, detail, cache) `worker/test_bills.js` (minutes agenda extraction and ordinance linking), `worker/test_why.js` (every "why" summary quote checked against `minutes/`) `worker/test_search.js` (ordinance search), `worker/test_unified_search.js` (unified search, tabs, bot summary, dictionary noise checks), `worker/test_ui.js` (article labels, full-text formatting, shared layout, about, 404, filters, contrast), `worker/test_home.js` (`/` feed, chips, hero, numbers; `/about` routing), `worker/test_seo.js` (titles, canonical, noindex, JSON-LD, robots/sitemap/llms.txt, summary sentences), `worker/test_minutes_tab.js` (`/minutes` index, search, pages; builds an index from a sample of `minutes/`), `scripts/test_minutes.js` / `scripts/test_wanju_minutes.js` / `scripts/test_jeonbuk_minutes.js` (minutes collectors, no network), and `scripts/test_why_quality.js` (rules of the "why" quality checker `scripts/checkWhyQuality.mjs`). The first two share the scenarios in `test_support/reliabilityCases.js`.

There is no linter or build step configured.

## Required local setup

- `.env` (copy from `.env.example`): `LAW_OC` (법제처 API key), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (comma-separated for multiple default recipients), `CRON_SCHEDULE` (cron expression, default hourly).
- `config.json` (copy from `config.example.json`): `watchList` array of `{ name, org, orgName?, sborg?, query?, knd?, display?, chatIds?, region?, optIn? }` — see README.md for field meanings and municipality codes. Per-item `chatIds` overrides the `.env` default recipients for that watch item (used to route different watch items to different chats/groups).
- The 법제처 Open API requires the calling server's IP/domain to be pre-registered against the API key; calls from an unregistered IP return `{"result": "사용자 정보 검증에 실패하였습니다.", ...}` instead of data.

## Architecture

Two long-running concerns share one process (`src/index.js`), started together by `npm start`:

1. **Scheduler** (`node-cron`, interval from `CRON_SCHEDULE`) — calls `monitor()` each tick.
2. **Telegram listener** (`src/telegramListener.js`) — an independent `while` loop using Telegram's `getUpdates` long polling, handling `/search`/`/검색`, `/subscribe`/`/구독`, and `/unsubscribe`/`/구독취소` commands. Its own consumed-update offset is persisted to `.last_update_id` so a restart doesn't reprocess old messages.

`npm run once` runs only `monitor()` a single time and exits; the listener is not started in that path.

### `monitor()` flow
`src/monitor.js` loads config/recipients and calls `runMonitor()` in `src/monitorCore.js`. **`monitorCore.js`, `format.js`, `articleDiff.js` and `subscriptions.js` must stay byte-identical in `src/` and `worker/src/`** (a test enforces this); only the injected store differs (`src/fileStore.js` vs `worker/src/sqlStore.js`). `src/index.js` is only the entry point — importing it starts the bot.

0. Every external request must go through `budget.take()`. Worker defaults fit the Cloudflare Free plan (45 of 50 requests per run, ARCHITECTURE.md 3.5); `src/monitor.js` passes unlimited defaults. Hitting the limit is normal: progress is saved and the next run resumes.
1. Page 1 of every watch item is fetched and alerted on first, then remaining pages round-robin across items from `__meta.progress[itemKey].nextPage`, then article backfill.
2. Baselines are per item (`state.json` → `__meta.baselines`), recorded only after every page was fetched (possibly over several runs); a fetch failure is not "0 results". New items, changed search scope, and legacy state without `__meta` are absorbed silently (`modeOf()`/`classify()` document the rules). Setting `state.json` to `{}` re-baselines; to force a re-announce see ARCHITECTURE.md 2.3.
3. A change is a different `promDate-promNo` for the same serial, or an unknown serial matched to an earlier record by 자치법규ID, else org+title.
   `orgName` keeps only ordinances whose 지자체기관명 equals it (`org` alone also returns every city/county in the province; the API has no province-only filter). Out-of-scope ordinances are still recorded silently, so `orgName` is deliberately not part of `scopeOf()` and toggling it never re-baselines or floods. Out-of-scope entries already in `progress.retry` are committed without sending (`outOfScopeCleared`). See ARCHITECTURE.md 2.8.
4. Recipients are the item's `chatIds` (or `.env` defaults, except for `optIn` items) plus `subscribers.json` entries for the item. A legacy `all` entry is expanded to the non-`optIn` items. One ordinance matched by several items is sent once per chat.
5. Each successful send is persisted in `__meta.deliveries` immediately; the ordinance's state and article snapshot are committed only once all recipients succeeded, otherwise the ordinance stays in `progress.retry` and the next run continues with the remaining recipients. HTTP 403 (bot blocked) counts as done. The delivery is recorded before the 200ms spacing, under both the configured chat id and the real chat id from Telegram's response, so `@name` and numeric ids of one chat count as one recipient. `skipPending` (Worker: `POST /admin/skip-pending`) commits `progress.retry` items without sending.
6. Missing article snapshots are backfilled, `ARTICLE_BACKFILL_LIMIT` per run.
7. `store.addChanges()` records detected changes (`new`/`amended`) and, from any list page already fetched, ordinances promulgated within 90 days (`recent`) for the Worker's public `/recent` page (`worker/src/recent.js`); see ARCHITECTURE.md 2.4. The page derives the region from `org_name` via `worker/src/regions.js` (display-only, separate from the alerting `orgName`), filtering in SQL before `LIMIT`; add a new region there too. `/recent` pages by a `(promDate, ordinanceKey, promKey)` cursor, 30 at a time; the SQL order is the only sort. `worker/src/cache.js` (5 min) is for `/` and the `/recent`, `/search` routes only, never `/status` or admin. `recent` rows are kept 1 year, detected rows 5 years; pruning runs once per UTC day.
8. Every detected change also gets one article comparison (`store.putComparison()`, `change_comparisons` table / `change_comparisons.json`) with a `status` saying whether/why there is a diff; see ARCHITECTURE.md 2.5. The Telegram summary is rendered from the stored comparison. Never spend extra requests on comparisons: unfinished ones stay `pending` (holding the old text in `before`) and are completed by the article backfill. `before` of a pending row must not be exposed by the API.

9. Records also carry the display `title`/`promDate` (`ordinance_identity` columns, filled silently by the page rotation) for the Worker's local search: `worker/src/search.js` is shared by `/search`, `/api/search` and the bot's `/search`, never calls the Law API, and must work while `title` is still empty (falls back to `name_key`). Synonyms live in `worker/src/searchTerms.json`. Never log a search term together with a chat id. See ARCHITECTURE.md 2.9.

10. `/recent` and `/search` cards expand in place via `worker/src/expand.js`, which fetches `GET /recent/:id?panel=1` (HTML fragment rendered by the same `renderBody()` as the detail page) on demand. Keep detail text out of the list pages, say on the card when there is no article comparison, draw both pages' cards with `renderCard()` (one 원문 link per card, visibly labelled "📄 원문 보기", in `.actions`, never in the panel except the comparison note of a newly enacted (`new`) ordinance, which links to its 원문), keep every expander a real link to `/recent/:id` (no-JS fallback; search results without history say so and their title opens the 원문 in a new tab; `expand.js` skips titles with `target`), and keep `.share` (🔗) copying the absolute detail URL (plain link without JS; if the clipboard fails, show the URL in the card; no `navigator.share`). The script is a string, not `fn.toString()` (bundler helpers would break it); tests run it with `test_support/miniDom.js`. See ARCHITECTURE.md 2.10.

11. All pages go through `renderPage()` in `worker/src/layout.js` (header menu, colours, shared notices such as `DELAY_NOTE`, 404 page). Show article numbers with `articleLabel()` and dates with `formatDate()` (`format.js`); stored values stay raw. `worker/src/articleText.js` breaks full texts at 항·호·목 and marks changed words at render time only. `TELEGRAM_BOT_NAME` in `worker/src/config.js` is the only place for the bot name; empty hides the button — never invent a bot link. Visual effects are Magic UI ideas ported to plain CSS (`glow.js` holds the only effect script): no external assets, no `infinite` animations, everything off under `prefers-reduced-motion`, and any new background behind text goes into the contrast test. Numbers on the home page must be computed or test-verified. See ARCHITECTURE.md 2.5 and 2.11.

12. `/minutes` (council minutes list and full-text speech search): `scripts/buildMinutesIndex.mjs` generates `worker/assets/minutes-data/` (gitignored, ~360MB) from `minutes/`; it ships as Workers static assets, never in the bundle, and `wrangler.jsonc` `build.command` regenerates it before deploy/dev when stale. Councils shown there are `COUNCILS` in `worker/src/regions.js`. Index and query share the tokenizer in `worker/src/minutesText.js`. Search runs in the separate Durable Object instance `minutes` (Worker CPU limit is 10ms), never in `main`; keep it within `MAX_INDEX_FILES` + `RESULTS_PER_PAGE` + 1 asset reads. Changing `parseMinutes()` can shift speech numbers in shared URLs. Never log search terms. See ARCHITECTURE.md 2.12.

13. SEO/GEO: every indexable page passes `path` (canonical, built on `SITE_URL` in `worker/src/config.js`) and `description` to `renderPage()`; without `path` a page is `noindex`. Head tags, JSON-LD, `/robots.txt`, `/sitemap.xml`, `/llms.txt` live in `worker/src/seo.js`, sentence summaries in `worker/src/describe.js`. Only stored values, omit unknown ones. Everything in the sitemap must be indexable (tested). See ARCHITECTURE.md 2.13.

14. Unified search: `/search` shows ordinances (`search.js`, `main`) and minutes (`minutesSearch.js`, `minutes` instance) together; `worker/src/searchNav.js` owns the URLs and type tabs (`/search?q=`, `&type=ordinance`, `/minutes?q=`). Old `/search?q=` and `/minutes?q=` URLs must keep working. A minutes failure must never hide ordinance results, and that response is not cached. Dictionary words match as substrings: check a new term against real titles for accidental hits (`화재` in 문화재단) before adding it. See ARCHITECTURE.md 2.9 and 2.14.

15. Home (`/`, `worker/src/home.js`) is the latest-changes feed under the dusk-city hero; the service description lives at `/about` (`guide.js`, `/how` redirects there). The feed reuses `/recent`'s first page, cache and `renderItem()`; region chips link to `/recent?region=` (no filter state on `/`), and the hero street signs are decoration, not a second filter. Keep text on `.sky` only (contrast-tested in `worker/test_home.js`). Update `MINUTES_COUNT` after adding minutes (tested). See ARCHITECTURE.md 2.15.

Never store, send or render the API's `자치법규상세링크` anywhere: it can contain the `OC` key. Build every user-facing link with `ordinanceUrl(id)` from `format.js` (not a stored `ordinance.url`, which older versions saved with the key in `progress.retry`), and pass logged API responses/errors through `redactOc()`.

### `src/lawApi.js` — API integration quirks worth knowing before touching this file
- Uses `target=ordin` (자치법규 목록 조회) for `fetchOrdinanceList`/`searchOrdinanceList`, and `target=ordin` with `MST=<id>` against `lawService.do` for `fetchOrdinanceDetail` (fetches full 조문 text). A related but incompatible endpoint, `target=lnkOrd`, does *not* support `org`/`sborg`/`knd`/`search` filters — do not switch to it for anything municipality-scoped (see API_ANALYSIS.md for the full parameter comparison).
- The Law API's JSON response shape is inconsistent/undocumented-in-practice, so `cleanOrdinanceData`'s `pick()` helper checks multiple candidate key names (Korean field names like `자치법규일련번호`/`공포일자`/`지자체기관명` and English fallbacks). `fetchOrdinanceList` also auto-detects the response root key and the results array key by shape (looks for an object with `totalCnt`, then the first array-valued field, falling back to single-object detection when `totalCnt === 1`) rather than assuming a fixed path, because the root key name has been observed to vary.
- Nothing exported here throws: `fetchOrdinanceList` (search) returns `[]` on failure, `fetchOrdinancePage` (monitor, exactly one request) reports `error`, and `fetchOrdinanceDetail` returns `null` (vs `[]` for no articles).
- `searchOrdinanceList` (local bot only; used by its `/search` listener command) queries each configured `watchList` target individually with a larger-than-`limit` page size, merges, sorts by `promDate` descending, deduplicates by ordinance `id`, then trims to `limit` — because fetching only `limit` results per target before merging can hide relevant matches. If `watchList` is empty it searches nationwide instead.

### `src/articleDiff.js`
- `toSnapshot(articles)` converts a `fetchOrdinanceDetail()` array into a `{ [조문번호]: { title, content } }` snapshot for storage in `articles_state.json`.
- `diffArticles(previous, current)` compares two snapshots and returns `{ no, title, type: '신설'|'개정'|'삭제', preview, before, after }` entries (`before`/`after` are full texts, `null` on the missing side); `previous === undefined` (ordinance never seen before) yields `[]` so no diff is shown on first sight. Word-level previews for `개정` (amended) articles use `{+added+}`/`[-removed-]` markers, which `src/format.js`'s `formatArticlePreviewHtml` renders as Telegram `<b>`/`<s>` tags.

### `src/telegramListener.js` — command routing
- Regexes match `/search`/`/검색`, `/subscribe`/`/구독`, `/unsubscribe`/`/구독취소` (with optional `@botname` suffix and optional argument).
- `/subscribe` or `/unsubscribe` with no argument shows a numbered menu of `watchList` items (✅ marks ones the requesting chat is already subscribed to). An argument is a 1-based index, a region name (`region`, or a unique substring of `name`), or `all`/`전체` (= every current item). Parsing and menu text live in `subscriptions.js`. Subscriptions are stored in `subscribers.json` as `{ [itemKey]: [chatId, ...] }`, where `itemKey` is the watch item's `name` (or `watch_<index>` if unnamed) — the same key `monitor()` uses in `state.json`.

### Other modules
- `src/store.js` — `loadState`/`saveState` against a JSON file path; `null` return from `loadState` is the sentinel meaning "no state file yet," relied on by the initial-run check in `index.js`. Used for `state.json`, `articles_state.json`, `recent_changes.json`, `change_comparisons.json`, and `subscribers.json` alike.
- `src/telegram.js` — `sendTelegramMessage` (HTML parse mode; throws on failure, returns `null` when unconfigured). The 200ms spacing lives in `monitorCore.js`.
- `src/getChatId.js` — one-off CLI script that reads recent `getUpdates` output and prints candidate chat IDs for `.env`.

## Council meeting minutes archive (`scripts/scrapeMinutes.mjs`)

Separate from the ordinance-monitoring bot: a local-only scraper that converts 전주시의회 회의록(meeting transcript) pages from council.jeonju.go.kr into Markdown files under `minutes/제<대수>대/제<회기>회/`, one file per committee/차수, for offline analysis (search, summarization, etc.). Not wired into the Telegram bot or `worker/` — it just archives text.

```bash
node scripts/scrapeMinutes.mjs [--daesu=13] <회기번호 또는 범위...>   # e.g. node scripts/scrapeMinutes.mjs 393-436
node scripts/scrapeWanjuMinutes.mjs [--from-daesu=9] [회기...]        # 완주군, 회기 생략 시 전 회기
node scripts/scrapeJeonbukMinutes.mjs [--from-daesu=12] [--raw=<dir>] [회기...]  # 전북특별자치도, 회기 생략 시 전 회기
```

- All collectors share `scripts/minutesCommon.mjs`: one request at a time, at least 1.2s apart including retries, no retry on 4xx refusals. They never overwrite existing files; rerunning the same command fetches only what is missing. Progress and failures go to `minutes/수집현황.md` (rendered from `수집현황.json`; never edit by hand). `--daesu` is inferred for 제393회 and later (제12대 393~431, 제13대 432~).
- **전주 임시회의록** (`scripts/jeonjuDrafts.mjs`): the council site lists only finalized minutes. For meetings of the last 180 days without one, `scrapeMinutes.mjs` takes CLIK entries marked `[임시]` (council 063013; `renderDraft()` reads both the council's own markup, which CLIK uses for 전주, and CLIK's common markup) and writes `status: 임시회의록`. Once the finalized file is saved, `replaceDrafts()` deletes only the `status` file with the same committee/차수/date; no other code deletes minutes. Drafts stay out of `bills.json`. See ARCHITECTURE.md 2.12.
- **완주군** (`minutes/완주군/제N대/제N회/`): the council's own server (`council.wanju.go.kr:8081`) is unreachable from the collection environment, so transcripts come from 국회도서관 CLIK (`clik.nanet.go.kr`, council code 063009), which the council fills with a delay. Files end in `_<DOCID>.md` and carry `region: 완주군`. The source has stray newlines inside tags and words; `renderMarkdown()` removes raw newlines first. `extractBills.mjs` reads only `minutes/제N대/` (전주), so 완주 files are not linked to ordinances yet.
- **전북특별자치도** (`minutes/전북특별자치도/제N대/제N회/`): collected from the council's own server (`r.jbstatecouncil.jeonbuk.kr`; also on CLIK as 063001), which lists every session with counts. Files end in `_JB<cdUid>.md`. 행정사무감사 is listed there by year, not session; the collector files it under the session whose dates contain it, with committee `○○위원회 행정사무감사` and `audit: <연도>`. `--raw=<dir>` keeps the source HTML so conversion changes need no new requests. On the site since 2026-12-30: `isMinutes()` includes this folder, so new files count toward `MINUTES_COUNT`. `parseMinutes()` has 전북-only rules (`isJeonbuk`: proposer notes, rosters without a headcount, decisions declared by bill name); keep them region-gated so 전주/완주 speech numbers never shift. Like 완주, its bills are not linked to ordinances.

- Runs locally only, same constraint as `worker/scripts/scrapeMembers.mjs` — council.jeonju.go.kr blocks non-Korean egress IPs (see `worker/README.md`), so this can't run from Cloudflare Workers.
- **Discovery**: `simple1.html?daesu=X&th=<회기번호>&tag=lcha` returns a fancytree (`<ul class="ui-fancytree-source">`) with that session's committees, 차수(session-instance)/date, and each meeting's `hfile` id fully expanded; other sessions in the same response stay collapsed with no `hfile`, so no additional scoping is needed once that URL shape is used. `parseTree()` walks the tree HTML in document order tracking the "current committee" (a bare-text `<li class='folder'>NAME<ul>` header, distinguishable by regex from every other `folder` li which starts with an `<a>`).
- **Transcript pages**: `/CLRecords/Retrieval2/index.php?hfile=<id>.html&daesu=<daesu>` (no session/auth needed) returns the full transcript as templated HTML — `renderMarkdown()`/`bodyToMarkdown()` convert it via targeted regex replacements (agenda-anchor headings → `###`, speaker role `<strong>○...</strong>` → bold, `<div class='L'|'R'>` → paragraph/italic-note lines, attendee/official/signer `<ul>` lists → markdown lists, `javascript:download_appendix('CODE')` refs → a direct `prg.downloadappendix.php?f_filename=CODE` URL) followed by a generic tag-strip/entity-decode pass — same regex-based approach as `worker/scripts/scrapeFiveMinuteSpeeches.mjs`, not an HTML parser library, since the page is consistently templated.
- Each output file has YAML frontmatter (daesu/session/committee/cha/date/hfile/sourceUrl) for downstream tooling to key off of, followed by the 의사일정/부의된(심사된) 안건 lists and the full transcript body.
- Appendix *attachments themselves* (PDF/HWP behind `prg.downloadappendix.php`) are not downloaded — only their titles and direct URLs are recorded in the Markdown.
- `scripts/extractBills.mjs` derives `worker/src/bills.json` (ordinance agenda metadata only, never transcript text) from `minutes/`; rerun it after adding minutes (`test_bills.js` fails when it is stale). `worker/src/bills.js` links bills to promulgated Jeonju ordinances for `/recent` by rule, at read time; when unsure it must return no link. See ARCHITECTURE.md 2.6.
- `worker/src/why.json` holds pre-written "왜 바뀌었나" summaries (proposer's claims in `proposal`, committee discussion in `review`), shown by `worker/src/why.js` (always name them with `whyLabel(revision)`: 제정 "왜 만들어졌나", 폐지 "왜 폐지됐나", otherwise "왜 바뀌었나"; `WHY_NAME` when speaking of all of them). The Worker must never call an LLM. Every sentence needs a verbatim quote with its speaker; never fill gaps by guessing (leave `proposal` empty instead). After editing, run `node scripts/reviewWhy.mjs`, which checks quotes and regenerates `WHY_REVIEW.md` (never edit that by hand). Procedure for new minutes: ARCHITECTURE.md 2.7.
- Re-run manually per session as new 회기 are held; there's no scheduler wired up for this (unlike the ordinance bot's cron).

## Reference docs in this repo

- `README.md` — Korean setup walkthrough (API key registration, bot creation, config fields, `/subscribe` usage).
- `ARCHITECTURE.md` — sequence diagram and detailed rationale for the initial-run shield, atomic state writes, and Telegram rate-limit handling.
- `API_ANALYSIS.md` — full parameter/field reference for the 법제처 Open API's `ordin` and `lnkOrd` endpoints, including municipality codes and `knd`/`rrClsCd` code tables; also documents bugs found in earlier code versions (already fixed in current `src/lawApi.js`).
- `CLIK_API.md` — 국회도서관 지방의정포털(CLIK) Open API reference (의안/회의록/의원정보 endpoints, params, response fields, 전주시의회 `rasmblyId=063013`); covers bill-proposer and meeting-minutes data that `src/lawApi.js` cannot provide (law.go.kr only has enacted-ordinance text, not proposal/process metadata). Includes a documented caveat: the demo key's `rasmblyId` filter did not behave as documented in live testing — re-verify with a real issued key before building on it. Not yet integrated into `worker/`.
- `FEATURE_SEARCH.md` — original spec for the `/search` Telegram feature.
- `INNOVATION.md` / `PROJECT_PLAN.md` — planning/ideation documents (PM-style feature proposals and an original WBS); useful for background on *why* a feature exists, but treat as historical/aspirational rather than a description of current behavior — cross-check against source before relying on them.
