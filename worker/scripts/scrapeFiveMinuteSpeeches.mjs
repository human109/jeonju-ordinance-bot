// One-off local scraper for 전주시의회 의원별 5분자유발언(5-minute floor speech) history.
//
// council.jeonju.go.kr is unreachable from Cloudflare Workers (confirmed blocked
// for non-Korean egress IPs — see project memory `cloudflare-workers-feasibility`),
// so this data is fetched locally and baked into the Worker as static data
// (src/speeches.json), same approach as scrapeMembers.mjs. Re-run manually to
// pick up newly given speeches.
//
// Usage: node scripts/scrapeFiveMinuteSpeeches.mjs > src/speeches.json

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BASE = 'https://council.jeonju.go.kr';
const HEADERS = { 'user-agent': 'Mozilla/5.0 (compatible; jeonju-ordinance-agent-seed-script)' };

// How many of each member's most recent speeches to keep (site lists newest-first, 10/page).
const MAX_PER_MEMBER = 5;

async function fetchText(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

function decodeEntities(str) {
  return str
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strip the boilerplate "5분자유발언 - {name} 의원, " prefix the site puts on every
 * title, since the speaker is already known from context. Falls back to the raw
 * (decoded) title if the prefix doesn't match, so nothing is ever dropped.
 */
function stripTitlePrefix(rawTitle) {
  const decoded = decodeEntities(rawTitle);
  const m = decoded.match(/^5분자유발언\s*-\s*.+?의원,\s*(.+)$/);
  return m ? m[1] : decoded;
}

/**
 * Split "제433회  제2차 본회의 2026.07.23 목요일" into meeting/date/weekday parts.
 */
function parseMeetingInfo(rawInfo) {
  const info = decodeEntities(rawInfo);
  const m = info.match(/^(.+?)\s+(\d{4}\.\d{2}\.\d{2})\s*(\S*요일)?$/);
  if (!m) return { meeting: info, date: '', weekday: '' };
  return { meeting: m[1].trim(), date: m[2], weekday: m[3] || '' };
}

/**
 * Parse the <div id="search_result"> table on five1.html?fmcode=X into speech
 * entries. Table alternates <tr><th>◎ meeting/date</th></tr> and
 * <tr><td><a href="?mode=view&uid=N...">title</a></td></tr> pairs, newest first.
 * A member with no speeches on record renders a single "검색된 발언내용이 없습니다." row.
 */
function parseSpeeches(html, fCode) {
  const idx = html.indexOf('id="search_result"');
  if (idx === -1) return [];
  const scope = html.slice(idx, idx + 20000);

  const entryRe = /<th scope="col" class="con">◎\s*([^<]+?)<\/th>[\s\S]*?<a href="\?mode=view&amp;uid=(\d+)[^"]*">([^<]+)<\/a>/g;
  const results = [];
  let m;
  while ((m = entryRe.exec(scope)) !== null) {
    const [, rawInfo, uid, rawTitle] = m;
    const { meeting, date, weekday } = parseMeetingInfo(rawInfo);
    results.push({
      uid,
      meeting,
      date,
      weekday,
      title: stripTitlePrefix(rawTitle),
      url: `${BASE}/source/kr/assembly/five1.html?mode=view&uid=${uid}&fmcode=${fCode}`,
    });
  }
  return results;
}

async function main() {
  const membersPath = join(__dirname, '..', 'src', 'members.json');
  const members = JSON.parse(readFileSync(membersPath, 'utf8'));
  console.error(`[scrapeFiveMinuteSpeeches] Loaded ${members.length} members from members.json.`);

  const byFCode = {};
  let totalSpeeches = 0;

  for (const member of members) {
    const url = `${BASE}/source/kr/assembly/five1.html?daesu=&fmcode=${member.fCode}`;
    try {
      const html = await fetchText(url);
      const speeches = parseSpeeches(html, member.fCode).slice(0, MAX_PER_MEMBER);
      byFCode[member.fCode] = speeches;
      totalSpeeches += speeches.length;
      console.error(`[scrapeFiveMinuteSpeeches] ✓ ${member.name} (${member.fCode}): ${speeches.length}건`);
    } catch (err) {
      byFCode[member.fCode] = [];
      console.error(`[scrapeFiveMinuteSpeeches] ✗ ${member.name} (${member.fCode}): ${err.message}`);
    }
    await new Promise((res) => setTimeout(res, 300));
  }

  process.stdout.write(JSON.stringify(byFCode, null, 2));
  console.error(`[scrapeFiveMinuteSpeeches] Done. ${totalSpeeches} speeches across ${members.length} members.`);
}

main().catch((err) => {
  console.error('[scrapeFiveMinuteSpeeches] Fatal:', err);
  process.exit(1);
});
