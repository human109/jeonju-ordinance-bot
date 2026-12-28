// 완주군의회 회의록 -> Markdown 아카이브 (minutes/완주군/제N대/제N회/)
// 사용: node scripts/scrapeWanjuMinutes.mjs [--from-daesu=9] [회기번호 또는 범위...]   회기를 생략하면 전 회기
// 완주군의회 회의록 서버(council.wanju.go.kr:8081)는 수집 환경에서 접속되지 않아, 같은 회의록을 공개하는
// 국회도서관 지방의정포털(CLIK, clik.nanet.go.kr)에서 받는다. 의회가 CLIK에 등록하기 전인 최근 회기는 목록에 없다.
// 이미 받은 문서(파일명 끝 _<DOCID>.md)는 건너뛰고 기존 파일은 덮어쓰지 않는다. 진행 상황은 minutes/수집현황.md.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MINUTES, createGet, parseSessions, recordStatus } from './minutesCommon.mjs';

const BASE = 'https://clik.nanet.go.kr';
const WANJU = '063009'; // CLIK 의회 코드
const WEEKDAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];

// 원본에는 세미콜론이 빠진 &middot도 나온다.
const ENTITIES = { nbsp: ' ', middot: '·', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', rarr: '→', sim: '∼', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => s
  .replace(/&(nbsp|middot|hellip|[lr][sd]quo|rarr|sim|lt|gt|quot|apos);?/g, (_, name) => ENTITIES[name]).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
/** 태그를 떼고 한 줄로 만든다. */
const line = (s) => decode(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

// ---- 1. 회의 목록 ----
/** 검색 결과 한 쪽. 같은 결과가 페이지 안에 여러 번 실려 있어 문서번호로 중복을 없앤다. */
export function parseList(html) {
  const total = Number(/id="totCnt" value="(\d+)"/.exec(html)?.[1]);
  const meetings = new Map();
  for (const [, daesu, session, cha, committee, date, id] of html.matchAll(
    /지방의회 회의록┼[^┼"]*완주군의회 제(\d+)대 (\d+)회 제(\d*)차 ([^┼"]*)┼[^┼"]*┼(\d{4}-\d{2}-\d{2})┼[^┼"]*┼(CLIK\w+)┼/g,
  )) {
    // 확정 전 회의록은 회의명 뒤에 "\\n[임시]"가 붙어 있다.
    const provisional = committee.includes('[임시');
    meetings.set(id, {
      daesu: Number(daesu), session: Number(session), cha: Number(cha) > 0 ? `제${cha}차` : '',
      committee: committee.replace(/(?:\\+n)?\[임시[^\]]*\]/, '').trim(), date, id, ...(provisional ? { provisional } : {}),
    });
  }
  return { total, meetings: [...meetings.values()] };
}

/** 최신순 목록을 minDaesu보다 오래된 회의가 나올 때까지 넘긴다. */
export async function fetchMeetings({ minDaesu, get }) {
  const found = new Map();
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({
      searchGubun: 'pi', searchSelect: 'Y', collection: 'minutes', page, pageIndex: page, sort: 'MTG_DE/DESC', pageSize: 10,
      piSearch: `PQ@@MULTI_RASMBLY_ID@@${WANJU}`,
    });
    const { total, meetings } = parseList(await get(`${BASE}/potal/search/searchList.do?${query}`));
    if (!(total > 0) || meetings.length === 0) throw new Error(`회의 목록 ${page}쪽을 읽지 못함`);
    for (const m of meetings) if (m.daesu >= minDaesu) found.set(m.id, m);
    if (meetings.some((m) => m.daesu < minDaesu) || page * 10 >= total) return [...found.values()];
  }
}

// ---- 2. 본문 -> Markdown ----
const textOf = (html, id) => line(new RegExp(`id='${id}'>([^]*?)</`).exec(html)?.[1] ?? '');

/** 의사일정, 부의된 안건 목록. 첫 줄이 제목이다. */
function agendaSection(html, id) {
  const block = new RegExp(`<ol id='${id}'>([^]*?)</ol>`).exec(html)?.[1];
  if (!block) return '';
  const [title, ...items] = [...block.matchAll(/<li[^>]*>([^]*?)<\/li>/g)].map((m) => line(m[1])).filter(Boolean);
  return title ? [`## ${title}`, ...items.map((item) => `- ${item}`)].join('\n') : '';
}

function bodyToMarkdown(html) {
  const text = html
    .replace(/<a href='#' class='go-to-top'[^]*?<\/a>/g, '')
    .replace(/<strong class='item-in-contents'[^>]*>([^]*?)<\/strong>/g, (_, t) => `\n### ${line(t)}\n`)
    .replace(/<strong>(\s*○[^]*?)<\/strong>/g, (_, t) => `\n**${line(t)}**\n`)
    .replace(/<p class='taged-line tag-R'>([^]*?)<\/p>/g, (_, t) => `\n*${line(t)}*\n`)
    .replace(/<\/t[dh]>\s*<t[dh][^>]*>/g, ' | ')
    .replace(/<hr\s*\/?>/g, '\n---\n')
    .replace(/<br\s*\/?>|<\/(?:p|div|tr|table|li)>/g, '\n');
  return text.split('\n').map(line).filter(Boolean).join('\n\n');
}

/** 출석의원, 출석공무원, 서명. 의원 이름은 여러 줄로 나뉘어 있어도 한 줄로 잇는다. */
function footerToMarkdown(html) {
  const groups = [];
  for (const [, kind, inner] of html.matchAll(/<p class='([^']*(?:attend|signature)[^']*)'[^>]*>([^]*?)<\/p>/g)) {
    if (kind.includes('head-line')) { groups.push({ title: line(inner), names: [], items: [] }); continue; }
    const group = groups.at(-1);
    if (!group) continue;
    const members = [...inner.matchAll(/<span class='attend-member'>([^]*?)<\/span>/g)].map((m) => line(m[1])).filter(Boolean);
    if (members.length === 0) group.items.push(line(inner));
    for (const member of members) (member.includes(':') ? group.items : group.names).push(member);
  }
  return groups.map(({ title, names, items }) => [
    '---', `**${title}**`, names.join(', '), items.filter(Boolean).map((item) => `- ${item}`).join('\n'),
  ].filter(Boolean).join('\n\n')).join('\n\n');
}

export function renderMarkdown(source, meeting) {
  // 회의록은 원래 한 줄짜리 HTML이고, 긴 문서에는 태그나 낱말 한가운데에 뜻 없는 줄바꿈이 끼어 있다.
  const html = source.replace(/\r?\n/g, '');
  const start = html.indexOf("<div id='minutes-body'>");
  if (start < 0) throw new Error('회의록 본문이 없는 응답');
  const popup = html.slice(start).search(/<!-- 레이어|<div class="pop_profile"/);
  const [body, footer = ''] = html.slice(start, popup < 0 ? undefined : start + popup).split("<div id='minutes-footer'>");
  const content = bodyToMarkdown(body).replace(/(?:\n\n---)+$/, '');
  if (!content) throw new Error('회의록 본문이 비어 있음');

  const opening = textOf(html, 'order-line') === '개회식';
  const committee = opening ? '개회식' : meeting.committee;
  const cha = opening ? '' : meeting.cha;
  const docType = textOf(html, 'minutes-title-line');
  const agenda = [agendaSection(html, 'agenda-block'), agendaSection(html, 'item-block')].filter(Boolean);
  const front = [
    '---', 'region: 완주군', `daesu: ${meeting.daesu}`, `session: ${meeting.session}`, `committee: ${committee}`, `cha: ${cha}`,
    `date: ${meeting.date}`, `weekday: ${WEEKDAYS[new Date(`${meeting.date}T00:00:00Z`).getUTCDay()]}`, `docType: ${docType}`,
    `office: ${textOf(html, 'office-line')}`, `docId: ${meeting.id}`,
    `sourceUrl: ${BASE}/minutes/viewer.do?collection=minutes&DOCID=${meeting.id}`, 'source: 국회도서관 지방의정포털(CLIK)',
    ...(meeting.provisional ? ['status: 임시회의록'] : []),
    `scrapedAt: ${new Date().toISOString()}`, '---',
  ].join('\n');
  const value = (id) => textOf(html, id).replace(/^[^:]*:\s*/, '');
  const text = [
    front, `# ${/class='session-line'>([^]*?)<\//.exec(html) ? line(/class='session-line'>([^]*?)<\//.exec(html)[1]) : ''} ${docType}${cha ? ` (${cha})` : ''}`,
    `**일시**: ${value('date-line')}  \n**장소**: ${value('place-line')}`, ...agenda, '---', content, footerToMarkdown(footer),
  ].filter(Boolean).join('\n\n');
  return { text: `${text}\n`, committee, cha };
}

// ---- 3. 수집 ----
const safe = (s) => s.replace(/[\\/:*?"<>|\s]+/g, '');

/** 한 회기의 회의 중 아직 없는 것만 받는다. */
export async function collectSession({ meetings, get, root = MINUTES }) {
  const [{ daesu, session }] = meetings;
  const dir = path.join(root, '완주군', `제${daesu}대`, `제${session}회`);
  fs.mkdirSync(dir, { recursive: true });
  const existing = new Set(fs.readdirSync(dir).map((name) => /_(CLIK\w+)\.md$/.exec(name)?.[1]));
  const failures = [];
  let saved = 0;
  for (const meeting of meetings) {
    if (existing.has(meeting.id)) { saved++; continue; }
    try {
      const html = await get(`${BASE}/minutes/viewer.do?collection=minutes&DOCID=${meeting.id}`);
      const { text, committee, cha } = renderMarkdown(html, meeting);
      const name = `${[safe(committee), cha, meeting.date, meeting.id].filter(Boolean).join('_')}.md`;
      fs.writeFileSync(path.join(dir, name), text, { flag: 'wx' });
      saved++;
      console.error(`  + ${name} (${text.length}자)`);
      if (/<(table|img)\b/.test(html.slice(html.indexOf("<div id='minutes-body'>")).split('minutes-footer')[0])) console.error(`  ! 본문에 표나 그림이 있음: ${name}`);
    } catch (error) {
      failures.push({ id: meeting.id, label: `${meeting.committee} ${meeting.cha}`.trim(), error: error.message });
      console.error(`  x ${meeting.id} ${meeting.committee} ${meeting.cha}: ${error.message}`);
    }
  }
  return { daesu, found: meetings.length, saved, failures };
}

async function main() {
  const args = process.argv.slice(2);
  const minDaesu = Number(args.find((a) => a.startsWith('--from-daesu='))?.split('=')[1] ?? 9);
  const only = parseSessions(args.filter((a) => !a.startsWith('--')));
  const get = createGet();
  const command = ['node scripts/scrapeWanjuMinutes.mjs', ...args].join(' ');
  const all = await fetchMeetings({ minDaesu, get });
  const sessions = Map.groupBy(all, (m) => m.session);
  console.error(`목록 ${all.length}건, ${sessions.size}개 회기`);
  for (const session of [...sessions.keys()].sort((a, b) => a - b)) {
    if (only.length > 0 && !only.includes(session)) continue;
    const result = await collectSession({ meetings: sessions.get(session), get });
    recordStatus('완주군', command, session, result);
    console.error(`[제${session}회] 보관 ${result.saved}/${result.found}, 실패 ${result.failures.length}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
