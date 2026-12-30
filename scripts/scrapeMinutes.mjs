// 전주시의회 회의록 -> Markdown 아카이브 (재작성본: 기존 스크립트가 폴더에서 유실되어 기존 출력 형식에 맞춰 복원)
// 사용: node scripts/scrapeMinutes.mjs [--daesu=13] <회기번호 또는 범위...>   예) 393-436
// 이미 받은 hfile(파일명 끝 _<hfile>.md)은 건너뛰고, 기존 파일은 절대 덮어쓰지 않는다.
// 정식본이 없는 최근 회의는 의회 사이트의 최근회의록에 [임시회의록]으로 올라온 것을 받아 표시해 두고, 정식본을 저장하면 그 임시본만 지운다 (jeonjuDrafts.mjs).
// 진행 상황과 실패는 회기마다 minutes/수집현황.md(.json)에 남는다. 같은 명령을 다시 실행하면 빠진 것만 받는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectDrafts, fetchDrafts, renderSiteDraft } from './jeonjuDrafts.mjs';
import { MINUTES, createGet, parseSessions, recordStatus, safe } from './minutesCommon.mjs';
import { JEONJU, renderMarkdown as renderClik, viewerUrl } from './scrapeWanjuMinutes.mjs';

const BASE = 'https://council.jeonju.go.kr';

/** 회기가 속한 대수. 제12대는 제393~431회, 제13대는 제432회부터다. */
export function daesuOf(session) {
  if (session >= 432) return 13;
  if (session >= 393) return 12;
  throw new Error(`제${session}회의 대수를 모름: --daesu로 지정`);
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
    if (hfile.slice(-6, -3) !== String(session)) continue;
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
  return h.replace(/\n{3,}/g, '\n\n').replace(/\n---(?:\n\n---)+(?=\n)/g, '\n---').trim();
}

function renderMarkdown(html, meta) {
  // docId가 있으면 CLIK 응답이다. 본문 마크업은 의회 사이트와 같고 바깥 틀만 다르다.
  const b = html.indexOf(meta.docId ? 'id="pageInfo"' : 'id="canvas"');
  if (b < 0 || !html.includes('id="pageSbj"')) throw new Error('회의록 본문이 없는 응답');
  let body = html.slice(b);
  if (meta.docId) body = body.split('<!-- //clik_view_minutes')[0].replace(/\s*<\/div>\s*$/, '');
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
    '---', `daesu: ${meta.daesu}`, `session: ${meta.session}`, `committee: ${meta.committee}`, `cha: ${meta.cha}`,
    `date: ${date}`, `weekday: ${weekday}`, `docType: ${h1}`, `issueNo: ${offItems[0] || ''}`, `office: ${offItems[1] || ''}`,
    ...(meta.docId ? [`docId: ${meta.docId}`, `sourceUrl: ${viewerUrl({ id: meta.docId })}`, 'source: 국회도서관 지방의정포털(CLIK)', 'status: 임시회의록']
      : [`hfile: ${meta.hfile}`, `sourceUrl: ${BASE}/CLRecords/Retrieval2/index.php?hfile=${meta.hfile}.html&daesu=${meta.daesu}`]),
    `scrapedAt: ${new Date().toISOString()}`, '---', ''].join('\n');
  const title = `# ${pageTitle} ${h1}${meta.cha ? ` (${meta.cha})` : ''}`;
  const head = `**일시**: ${when}  \n**장소**: ${where}`;
  return { text: [front, title, '', head, '', sections.join('\n\n'), sections.length ? '\n---\n' : '', md, ''].join('\n'), date };
}

/**
 * 전주시 임시회의록. url이 있으면 의회 사이트에서, 없으면 CLIK에서 받은 것이다.
 * CLIK의 정식본은 의회 사이트와 같은 마크업으로 실려 있다. CLIK의 임시본은 아직 본 적이 없어, 완주군 임시본처럼
 * CLIK 공통 마크업으로 오는 경우도 읽는다. 둘 다 아니면 저장하지 않고 실패로 남긴다.
 */
export function renderDraft(html, meeting) {
  if (meeting.url) return renderSiteDraft(html, meeting);
  if (html.includes("id='minutes-body'")) return renderClik(html, meeting, JEONJU);
  const { id, committee, cha } = meeting;
  return { text: renderMarkdown(html, { ...meeting, docId: id }).text, committee, cha, hasTable: /<(table|img)\b/.test(html.slice(html.indexOf('id="pageInfo"'))) };
}

// ---- 3. 수집 ----
/** 한 회기에서 아직 없는 회의록만 받는다. { daesu, found, saved, failures } */
export async function collectSession({ session, daesu, get, root = MINUTES }) {
  const dir = path.join(root, `제${daesu}대`, `제${session}회`);
  const failures = [];
  let meetings;
  try {
    meetings = parseTree(await get(`${BASE}/source/kr/assembly/simple1.html?daesu=${daesu}&th=${session}&tag=lcha`), session);
  } catch (e) {
    return { daesu, found: 0, saved: 0, failures: [{ id: '-', label: '회의 목록', error: e.message }] };
  }
  if (meetings.length > 0) fs.mkdirSync(dir, { recursive: true });
  const existing = new Set((fs.existsSync(dir) ? fs.readdirSync(dir) : []).map(f => (f.match(/_([0-9A-Za-z]+)\.md$/) || [])[1]).filter(Boolean));
  console.error(`[제${session}회] 발견 ${meetings.length}건, 기존 ${existing.size}건`);
  let saved = 0;
  for (const mt of meetings) {
    if (existing.has(mt.hfile)) { saved++; continue; }
    try {
      const html = await get(`${BASE}/CLRecords/Retrieval2/index.php?hfile=${mt.hfile}.html&daesu=${daesu}`);
      const cha = (mt.title.match(/^(제\d+차)/) || [, ''])[1];
      const { text, date } = renderMarkdown(html, { daesu, session, committee: mt.committee, cha, hfile: mt.hfile, date: '' });
      if (/<\/?(div|a|strong|ul|li|br|span)\b|<\?/.test(text.split('\n---\n').slice(2).join('\n'))) console.error(`  ! 태그 잔존 의심: ${mt.hfile}`);
      const name = [safe(mt.committee), cha, date, mt.hfile].filter(Boolean).join('_') + '.md';
      fs.writeFileSync(path.join(dir, name), text, { encoding: 'utf8', flag: 'wx' });
      saved++; console.error(`  + ${name} (${text.length}자)`);
    } catch (e) {
      failures.push({ id: mt.hfile, label: `${mt.committee} ${mt.title}`.trim(), error: e.message });
      console.error(`  x ${mt.hfile} ${mt.committee} ${mt.title}: ${e.message}`);
    }
  }
  return { daesu, found: meetings.length, saved, failures };
}

async function main() {
  const args = process.argv.slice(2);
  const fixed = args.find(a => a.startsWith('--daesu='))?.split('=')[1];
  const targets = args.filter(a => !a.startsWith('--'));
  const get = createGet();
  const command = `node scripts/scrapeMinutes.mjs ${args.join(' ')}`;
  const sessions = parseSessions(targets);
  const { drafts, error } = await fetchDrafts({ get });
  const draftFailure = error && { id: '-', label: '임시회의록 목록(최근회의록)', error };
  if (error) console.error(`  x ${draftFailure.label}: ${error} (CLIK에서 대신 찾음)`);
  console.error(`최근 전주시 임시회의록 ${drafts.length}건`);
  for (const session of sessions) {
    const daesu = fixed ? Number(fixed) : daesuOf(session);
    const result = await collectDrafts({ session, daesu, drafts, get, render: renderDraft, result: await collectSession({ session, daesu, get }) });
    // 목록을 읽지 못하면 정식본이 하나도 없는 회기에만 실패로 남긴다. 빠진 임시본이 있는지 알 수 없기 때문이다.
    if (draftFailure && result.found === (result.drafts ?? 0)) result.failures.push(draftFailure);
    recordStatus('전주시', command, session, result);
    console.error(`[제${session}회] 보관 ${result.saved}/${result.found} (임시 ${result.drafts ?? 0}), 실패 ${result.failures.length}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
