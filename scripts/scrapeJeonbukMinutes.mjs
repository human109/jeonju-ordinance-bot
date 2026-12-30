// 전북특별자치도의회 회의록 -> Markdown 아카이브 (minutes/전북특별자치도/제N대/제N회/)
// 사용: node scripts/scrapeJeonbukMinutes.mjs [--from-daesu=12] [--raw=<폴더>] [회기번호 또는 범위...]   회기를 생략하면 전 회기
// 도의회 전자회의록(r.jbstatecouncil.jeonbuk.kr)에서 직접 받는다. 국회도서관 CLIK에도 있지만(의회 코드 063001),
// 원본 쪽이 회기별 전체 목록과 건수를 주고 행정사무감사를 구분한다.
// 이미 받은 문서(파일명 끝 _JB<cdUid>.md)는 건너뛰고 기존 파일은 덮어쓰지 않는다. 진행 상황은 minutes/수집현황.md.
// --raw를 주면 받은 원문을 그 폴더에 압축해 두고, 변환 규칙을 고쳐 다시 만들 때 서버에 다시 요청하지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { MINUTES, collectMeetings, createGet, line, parseSessions, recordStatus, weekdayOf } from './minutesCommon.mjs';

const BASE = 'https://r.jbstatecouncil.jeonbuk.kr';
const REGION = '전북특별자치도';
const AUDIT = '-'; // 회기 종류가 '-'인 묶음은 회기 번호 자리에 연도가 들어간 행정사무감사다

const viewerUrl = ({ cdUid }) => `${BASE}/assem/viewer.do?cdUid=${cdUid}`;
const isoDate = (s) => s.replaceAll('.', '-');

// ---- 1. 회의 목록 ----
async function getList(get, name, query) {
  const body = await get(`${BASE}/assem/search/simple/${name}.json?${new URLSearchParams({ ...query, searchCtGroup: '' })}`);
  try {
    const list = JSON.parse(body);
    if (Array.isArray(list)) return list;
  } catch { /* 아래에서 던진다 */ }
  throw new Error(`회의 목록을 읽지 못함: ${name} ${JSON.stringify(query)}`);
}

/**
 * minDaesu대부터 가장 최근 대수까지의 회의 전체. 행정사무감사는 회의 날짜가 든 회기에 넣는다.
 * warnings는 사이트가 회기 목록에서 알린 건수와 실제 목록이 다른 곳이다.
 */
export async function fetchMeetings({ minDaesu, get }) {
  const meetings = [];
  const warnings = [];
  for (let daesu = minDaesu; ; daesu++) {
    const terms = await getList(get, 'LoadingSession_Year', { searchCsDaesoo: daesu });
    if (terms.length === 0) break;
    const sessions = terms.filter((t) => t.csTypeNm !== AUDIT);
    for (const { csNum, csTypeNm, cnt } of terms) {
      const records = await getList(get, 'LoadingList', { searchCsSession: csNum });
      if (records.length !== cnt) warnings.push(`제${daesu}대 ${csNum}: 안내 ${cnt}건, 목록 ${records.length}건`);
      for (const { cdUid, ctNm, cdDate, cdChasoo, cdRitual, cdRitualNm, cdImsi } of records) {
        const audit = csTypeNm === AUDIT;
        const session = audit ? sessions.find((s) => s.csSdate <= cdDate && cdDate <= s.csEdate)?.csNum : csNum;
        if (!session) throw new Error(`행정사무감사(${cdDate} ${ctNm})가 열린 회기를 찾지 못함`);
        const committee = cdRitual > 0 ? cdRitualNm : ctNm.trim();
        meetings.push({
          id: `JB${cdUid}`, cdUid, daesu, session, committee: audit ? `${committee} 행정사무감사` : committee,
          cha: cdChasoo > 0 ? `제${cdChasoo}${audit ? '호' : '차'}` : '', date: isoDate(cdDate),
          ...(audit ? { audit: `${csNum}년도` } : {}), ...(cdImsi === 'Y' ? { provisional: true } : {}),
        });
      }
    }
  }
  if (meetings.length === 0) throw new Error('회의 목록이 비어 있음');
  return { meetings, warnings };
}

// ---- 2. 본문 -> Markdown ----
/** 의사일정(항목이 dd)과 부의된·심사된 안건(항목이 class 있는 dl). 제목은 dt다. */
function agendaToMarkdown(head) {
  return [...head.matchAll(/<(dt|dd|dl) class=[^>]*>([^]*?)<\/\1>/g)].map(([, tag, inner]) => [tag, line(inner)]).filter(([, text]) => text)
    .map(([tag, text]) => (tag === 'dt' ? `\n## ${text}` : `- ${text}`)).join('\n').trim();
}

function bodyToMarkdown(html) {
  // &lt; 같은 글자는 마지막에 한 번만 푼다. 먼저 풀면 뒤에서 태그로 보고 지운다.
  const strip = (t) => t.replace(/<[^>]*>/g, '').trim();
  const text = html
    .replace(/<a [^>]*name="viewLink\d+"[^>]*>([^]*?)<\/a>/g, (_, t) => `\n**○${strip(t).replace(/^[↘○]\s*/, '')}**\n`)
    .replace(/<p class="fw500[^"]*">([^]*?)<\/p>/g, (_, t) => (strip(t) ? `\n### ${strip(t)}\n` : ''))
    .replace(/<div class="por">([^]*?)<\/div>/g, (_, t) => (strip(t) ? `\n*${strip(t)}*\n` : ''))
    .replace(/<\/t[dh]>\s*<t[dh][^>]*>/g, ' | ')
    .replace(/<br\s*\/?>|<\/(?:p|div|tr|table|li|dl|dt|dd)>/g, '\n');
  return text.split('\n').map(line).filter(Boolean).join('\n\n');
}

/** 출석의원, 서명의원, 출석공무원 등. 의원 이름(a)은 한 줄로 잇고 나머지(dl)는 목록으로 쓴다. */
function footerToMarkdown(html) {
  return html.split(/<div class="con94" id="attend/).slice(1).map((group) => {
    const names = [...group.matchAll(/<a [^>]*>([^]*?)<\/a>/g)].map((m) => line(m[1])).filter(Boolean);
    const items = [...group.matchAll(/<dl class=[^>]*>([^]*?)<\/dl>/g)].map((m) => line(m[1])).filter(Boolean);
    return ['---', `**${line(/<dt[^>]*>([^]*?)<\/dt>/.exec(group)?.[1] ?? '')}**`, names.join(', '), items.map((item) => `- ${item}`).join('\n')].filter(Boolean).join('\n\n');
  }).join('\n\n');
}

export function renderMarkdown(source, meeting) {
  const html = source.replace(/\r?\n/g, ' ');
  const [, head, body, tail] = /<div id="headBox">([^]*?)<div id="bodyBox">([^]*?)<div id="tailBox">([^]*?)<div id="dicBox">/.exec(html) ?? [];
  if (body === undefined) throw new Error('회의록 본문이 없는 응답');
  const content = bodyToMarkdown(body);
  if (!content) throw new Error('회의록 본문이 비어 있음');

  const { committee, cha } = meeting;
  const valueOf = (id) => line(new RegExp(`id="${id}">([^]*?)</div>`).exec(head)?.[1] ?? '');
  const docType = line(/<div class="fz36[^"]*">([^]*?)<\/div>/.exec(head)?.[1] ?? '');
  const agency = valueOf('agency').replace(/^[^:]*:\s*/, '');
  const front = [
    '---', `region: ${REGION}`, `daesu: ${meeting.daesu}`, `session: ${meeting.session}`, `committee: ${committee}`, `cha: ${cha}`,
    `date: ${meeting.date}`, `weekday: ${weekdayOf(meeting.date)}`, `docType: ${docType}`, `office: ${valueOf('subplace')}`, `docId: ${meeting.id}`,
    `sourceUrl: ${viewerUrl(meeting)}`, 'source: 전북특별자치도의회 전자회의록',
    ...(meeting.audit ? [`audit: ${meeting.audit}`] : []), ...(meeting.provisional ? ['status: 임시회의록'] : []),
    `scrapedAt: ${new Date().toISOString()}`, '---',
  ].join('\n');
  const facts = [['일시', valueOf('date').replace(/^일\s*시\s*:?\s*/, '')], ['장소', valueOf('place').replace(/^장\s*소\s*:?\s*/, '')], ['피감사기관', agency]];
  const text = [
    front, `# ${valueOf('count')} ${docType}${cha ? ` (${cha})` : ''}`, facts.filter(([, value]) => value).map(([name, value]) => `**${name}**: ${value}`).join('  \n'),
    agendaToMarkdown(head), '---', content, footerToMarkdown(tail),
  ].filter(Boolean).join('\n\n');
  return { text: `${text}\n`, committee, cha, hasTable: /<table\b|<img [^>]*src="(?!\/img\/)/.test(body) };
}

// ---- 3. 수집 ----
/** 회의록 원문(viewer.do)을 dir에 보관하고 다음부터 그것을 쓴다. 목록은 늘 새로 받는다. */
export function withCache(get, dir) {
  fs.mkdirSync(dir, { recursive: true });
  return async (url) => {
    const id = /viewer\.do\?cdUid=(\d+)$/.exec(url)?.[1];
    if (!id) return get(url);
    const file = path.join(dir, `${id}.html.gz`);
    if (fs.existsSync(file)) return gunzipSync(fs.readFileSync(file)).toString('utf-8');
    const html = await get(url);
    fs.writeFileSync(file, gzipSync(html));
    return html;
  };
}

/** 한 회기의 회의 중 아직 없는 것만 받는다. */
export async function collectSession({ meetings, get, root = MINUTES }) {
  const [{ daesu, session }] = meetings;
  return collectMeetings({ dir: path.join(root, REGION, `제${daesu}대`, `제${session}회`), meetings, get, urlOf: viewerUrl, render: renderMarkdown });
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const only = parseSessions(args.filter((a) => !a.startsWith('--')));
  const raw = option('raw');
  const get = raw ? withCache(createGet(), raw) : createGet();
  const { meetings, warnings } = await fetchMeetings({ minDaesu: Number(option('from-daesu') ?? 12), get });
  const sessions = Map.groupBy(meetings, (m) => m.session);
  console.error(`목록 ${meetings.length}건, ${sessions.size}개 회기`);
  for (const warning of warnings) console.error(`! 건수가 다름: ${warning}`);
  for (const session of [...sessions.keys()].sort((a, b) => a - b)) {
    if (only.length > 0 && !only.includes(session)) continue;
    const result = await collectSession({ meetings: sessions.get(session), get });
    recordStatus(REGION, 'node scripts/scrapeJeonbukMinutes.mjs', session, result);
    console.error(`[제${session}회] 보관 ${result.saved}/${result.found}, 실패 ${result.failures.length}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
