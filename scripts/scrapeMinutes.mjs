// 전주시의회 회의록 -> Markdown 아카이브 (재작성본: 기존 스크립트가 폴더에서 유실되어 기존 출력 형식에 맞춰 복원)
// 사용: node scripts/scrapeMinutes.mjs [--daesu=13] <회기번호...>
// 이미 받은 hfile(파일명 끝 _<hfile>.md)은 건너뛰고, 기존 파일은 절대 덮어쓰지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://council.jeonju.go.kr';
const args = process.argv.slice(2);
const daesu = (args.find(a => a.startsWith('--daesu=')) || '--daesu=13').split('=')[1];
const sessions = args.filter(a => /^\d+$/.test(a));

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(60000) });
      if (res.ok) return await res.text();
      if (i === tries - 1) throw new Error('HTTP ' + res.status);
    } catch (e) { if (i === tries - 1) throw e; }
    await sleep(1500 * (i + 1));
  }
}
const decode = s => s
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#0?39;|&apos;/g, "'").replace(/&middot;/g, '·').replace(/&hellip;/g, '…')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
const strip = s => decode(s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ''));

// ---- 1. 회기 트리 파싱: 위원회/차수/hfile ----
function parseTree(html, session) {
  const start = html.indexOf('ui-fancytree-source');
  const end = html.indexOf('</ul>\n</div>', start);
  const tree = html.slice(start, end > 0 ? end : undefined);
  const re = /<li class='folder'>([^<]+)<ul>|<a href="\/CLRecords\/Retrieval2\/index\.php\?hfile=([0-9A-Za-z]+)\.html&amp;daesu=\d+(#angun\d+)?"[^>]*title="([^"]*)"/g;
  let m, committee = '';
  const meetings = new Map();
  while ((m = re.exec(tree))) {
    if (m[1] !== undefined) { committee = m[1].trim(); continue; }
    const hfile = m[2];
    if (hfile.slice(-6, -3) !== session) continue;
    const title = decode(m[4]).replace(/\(새창\)$/, '');
    const cur = meetings.get(hfile) || { hfile, committee, title: '' };
    if (!m[3] && /^제\d+차/.test(title)) cur.title = title;
    meetings.set(hfile, cur);
  }
  return [...meetings.values()];
}

// ---- 2. 회의록 본문 -> Markdown ----
function listItems(ul) {
  return [...ul.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(x => {
    const l = x[1].match(/<span class='name_left'>([\s\S]*?)<\/span>/);
    const r = x[1].match(/<span class='name_right'>([\s\S]*?)<\/span>/);
    if (l && r) return { left: strip(l[1]).trim(), right: strip(r[1]).trim() };
    return { left: strip(x[1]).trim(), right: '' };
  });
}

function bodyToMarkdown(h) {
  // 목록(출석자 등)
  h = h.replace(/<div class='L'[^>]*><strong>(○[^<]*)<\/strong><\/div>\s*<ul class="public_list2?">([\s\S]*?)<\/ul>/g, (_, title, ul) => {
    const items = listItems(ul);
    const body = /public_list2/.test(_)
      ? items.map(i => i.left).join(', ')
      : items.map(i => i.right ? `- ${i.left}: ${i.right}` : `- ${i.left}`).join('\n');
    return `\n\n---\n\n**${strip(title).trim()}**\n\n${body}\n\n`;
  });
  // 부록 참조
  h = h.replace(/<a href="javascript:download_appendix\('([^']+)'\)">([\s\S]*?)<\/a>/g,
    (_, code, t) => `\n\n📎 부록: ${strip(t).trim()} — ${BASE}/CLRecords/Retrieval/prg.downloadappendix.php?f_filename=${code}\n\n`);
  h = h.replace(/\(\s*참\s*조\s*\)<br \/>/g, '');
  // 안건 앵커 -> ###
  h = h.replace(/<a name='angun\d+' id='angun\d+'><\/a><strong>([\s\S]*?)<\/strong>[\s\S]*?<br \/>\s*<br \/>/g,
    (_, t) => `\n\n### ${strip(t).trim()}\n\n`);
  // 발언자
  h = h.replace(/<strong>(○[\s\S]*?)<\/strong>/g, (_, t) => `\n\n**${strip(t).trim()}**\n\n`);
  // R/L 라인
  h = h.replace(/<div class='R'>([\s\S]*?)<\/div>/g, (_, t) => `\n\n*${strip(t).trim()}*\n\n`);
  h = h.replace(/<div class='L'[^>]*>([\s\S]*?)<\/div>/g, (_, t) => `\n\n${strip(t).trim()}\n\n`);
  h = h.replace(/<hr\s*\/?>/g, '\n\n---\n\n');
  h = h.replace(/<\?[\s\S]*?\?>/g, '');
  h = strip(h);
  h = h.split('\n').map((l, i, a) => l.replace(/[ \t]+$/g, '').replace(/(\S) {2,}(?=\S)/g, '$1 ')).join('\n');
  return h.replace(/\n{3,}/g, '\n\n').trim();
}

function renderMarkdown(html, meta) {
  const b = html.indexOf('id="canvas"');
  let body = html.slice(b);
  body = body.slice(0, body.search(/<\/div>\s*<\/div>\s*<script/) > 0 ? body.search(/<\/div>\s*<\/div>\s*<script/) : undefined);
  const pageTitle = strip((body.match(/<p class='pageTitle'>([\s\S]*?)<\/p>/) || [, ''])[1]).trim();
  const h1 = strip((body.match(/<h1 id="pageSbj">([\s\S]*?)<\/h1>/) || [, ''])[1]).trim();
  const offices = [...body.matchAll(/<ul class="pageOffice">([\s\S]*?)<\/ul>/g)][0];
  const offItems = offices ? [...offices[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map(x => strip(x[1]).trim()) : [];
  const when = strip((body.match(/<div class='clear bold'>\s*일\s*시\s*:([\s\S]*?)<\/div>/) || [, ''])[1]).trim();
  const where = strip((body.match(/<div class='clear bold'>\s*장\s*소\s*:([\s\S]*?)<\/div>/) || [, ''])[1]).trim();
  const dm = when.match(/(\d{4})년\s*(\d{2})월\s*(\d{2})일\(([가-힣])\)/);
  const wk = { 월: '월요일', 화: '화요일', 수: '수요일', 목: '목요일', 금: '금요일', 토: '토요일', 일: '일요일' };
  const date = dm ? `${dm[1]}-${dm[2]}-${dm[3]}` : meta.date;
  const weekday = dm ? wk[dm[4]] : '';

  // 의사일정/안건 섹션
  const sections = [];
  const secRe = /<strong>(?:&nbsp;)*\s*([^<]*?)<\/strong><br \/>\s*((?:<a href='#angun\d+'>[\s\S]*?<\/a><br \/>\s*)+)<hr \/>/g;
  let sm, lastEnd = 0;
  while ((sm = secRe.exec(body))) {
    const items = [...sm[2].matchAll(/<a href='#angun\d+'>([\s\S]*?)<\/a>/g)].map(x => strip(x[1]).trim());
    sections.push(`## ${sm[1].trim()}\n${items.map(i => `- ${i}`).join('\n')}`);
    lastEnd = secRe.lastIndex;
  }
  let rest = body.slice(lastEnd || body.indexOf("<div class='R'>"));
  const md = bodyToMarkdown(rest);

  const front = [
    '---', `daesu: ${daesu}`, `session: ${meta.session}`, `committee: ${meta.committee}`, `cha: ${meta.cha}`,
    `date: ${date}`, `weekday: ${weekday}`, `docType: ${h1}`, `issueNo: ${offItems[0] || ''}`, `office: ${offItems[1] || ''}`,
    `hfile: ${meta.hfile}`, `sourceUrl: ${BASE}/CLRecords/Retrieval2/index.php?hfile=${meta.hfile}.html&daesu=${daesu}`,
    `scrapedAt: ${new Date().toISOString()}`, '---', ''].join('\n');
  const title = `# ${pageTitle} ${h1}${meta.cha ? ` (${meta.cha})` : ''}`;
  const head = `**일시**: ${when}  \n**장소**: ${where}`;
  return { text: [front, title, '', head, '', sections.join('\n\n'), sections.length ? '\n---\n' : '', md, ''].join('\n'), date };
}

// ---- 3. main ----
const safe = s => s.replace(/[\\/:*?"<>|\s]+/g, '');
for (const session of sessions) {
  const dir = path.join(ROOT, 'minutes', `제${daesu}대`, `제${session}회`);
  fs.mkdirSync(dir, { recursive: true });
  const existing = new Set(fs.readdirSync(dir).map(f => (f.match(/_([0-9A-Za-z]+)\.md$/) || [])[1]).filter(Boolean));
  const tree = await get(`${BASE}/source/kr/assembly/simple1.html?daesu=${daesu}&th=${session}&tag=lcha`);
  const meetings = parseTree(tree, session);
  console.error(`[제${session}회] 발견 ${meetings.length}건, 기존 ${existing.size}건`);
  let ok = 0, skip = 0, fail = 0;
  for (const mt of meetings) {
    if (existing.has(mt.hfile)) { skip++; continue; }
    try {
      const html = await get(`${BASE}/CLRecords/Retrieval2/index.php?hfile=${mt.hfile}.html&daesu=${daesu}`);
      const cha = (mt.title.match(/^(제\d+차)/) || [, ''])[1];
      const { text, date } = renderMarkdown(html, { session, committee: mt.committee, cha, hfile: mt.hfile, date: '' });
      if (/<\/?(div|a|strong|ul|li|br|span)\b|<\?/.test(text.split('\n---\n').slice(2).join('\n'))) console.error(`  ! 태그 잔존 의심: ${mt.hfile}`);
      const name = [safe(mt.committee), cha, date, mt.hfile].filter(Boolean).join('_') + '.md';
      const out = path.join(dir, name);
      if (fs.existsSync(out)) { skip++; continue; }
      fs.writeFileSync(out, text.split('\n').join(String.fromCharCode(13, 10)), { encoding: 'utf8', flag: 'wx' });
      ok++; console.error(`  + ${name} (${text.length}자)`);
    } catch (e) { fail++; console.error(`  x ${mt.hfile} ${mt.committee} ${mt.title}: ${e.message}`); }
    await sleep(400);
  }
  console.error(`[제${session}회] 신규 ${ok}, 건너뜀 ${skip}, 실패 ${fail}`);
}
