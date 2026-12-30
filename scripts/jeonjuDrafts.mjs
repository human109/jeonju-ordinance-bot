// 전주시의회 임시회의록. 의회 사이트의 "최근회의록" 목록에서 [임시회의록] 표시가 있는 회의를 받는다.
// 그 목록을 읽지 못할 때만 CLIK에 [임시]로 공개된 것을 대신 찾는다.
// scrapeMinutes.mjs가 정식본을 받은 뒤에 부른다. 정식본은 어떤 경우에도 고치거나 지우지 않는다 (ARCHITECTURE.md 2.12).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MINUTES, collectMeetings, line, safe } from './minutesCommon.mjs';
import { parseMinutes } from './buildMinutesIndex.mjs';
import { JEONJU, fetchMeetings, renderMarkdown, viewerUrl } from './scrapeWanjuMinutes.mjs';

const BASE = 'https://council.jeonju.go.kr';
const DRAFT_DAYS = 180; // 이보다 오래된 회의는 정식본이 있다고 보고 목록을 더 넘기지 않는다

// ---- 1. 임시회의록 목록 ----
/**
 * 최근회의록 목록 한 쪽. 확정본도 함께 실리고, 임시본만 회의명 끝에 [임시회의록]이 붙는다.
 * publish와 th_sch 파라미터는 값을 줘도 목록이 그대로라 쓰지 않는다. 모르는 모양의 행이 있으면 빠뜨리지 않고 던진다.
 */
export function parseLateList(html) {
  return [...html.matchAll(/<tr>([^]*?)<\/tr>/g)].map((m) => m[1]).filter((row) => row.includes('class="sbj"')).map((row) => {
    const [, uid, name] = /<a href="\/council\/viewer\/minutes\/(\d+)\.do"(?:\s+[\w-]+="[^"]*")*\s*>([^]*?)<\/a>/.exec(row) ?? [];
    const [, daesu] = /<td>\s*제(\d+)대/.exec(row) ?? [];
    const [, y, month, day] = /(\d{4})\. (\d{1,2})\. (\d{1,2})\./.exec(row.slice(row.indexOf('</a>'))) ?? [];
    const [, session, committee, order, mark] = /^제(\d+)회\([^)]*\) (.+?) (제\d+차|개회식)(?: \[(임시회의록)\])?$/.exec(line(name ?? '')) ?? [];
    if (!uid || !daesu || !y || !session) throw new Error(`최근회의록 목록의 행을 읽지 못함: ${line(name ?? row).slice(0, 80)}`);
    const opening = order === '개회식'; // 정식본의 파일명과 같게 한다
    return {
      daesu: Number(daesu), session: Number(session), committee: opening ? '개회식' : committee.replace(/(위원회)\s*행정사무감사$/, '$1 행정사무감사'),
      cha: opening ? '' : order, date: `${y}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`,
      id: `JJ${uid}`, url: `${BASE}/council/viewer/minutes/${uid}.do`, provisional: Boolean(mark),
    };
  });
}

async function fetchSiteDrafts({ since, get }) {
  const drafts = new Map();
  for (let page = 1; ; page++) {
    const html = await get(`${BASE}/council/assembly/minutes/late.do?flag=all&page=${page}`);
    const meetings = parseLateList(html);
    if (meetings.length === 0) throw new Error(`최근회의록 목록 ${page}쪽을 읽지 못함`);
    for (const m of meetings) if (m.provisional && m.date >= since) drafts.set(m.id, m);
    const last = Number(/page=(\d+)[^']*' class='num_last'/.exec(html)?.[1] ?? page);
    if (meetings.some((m) => m.date < since) || page >= last) return [...drafts.values()];
  }
}

/** 최근 임시회의록. error는 의회 목록을 읽지 못한 이유이고, 그때의 drafts는 CLIK에서 찾은 것이다. */
export async function fetchDrafts({ get, now = Date.now() }) {
  const since = new Date(now - DRAFT_DAYS * 86400000).toISOString().slice(0, 10);
  try {
    return { drafts: await fetchSiteDrafts({ since, get }), error: null };
  } catch (error) {
    const found = await fetchMeetings({ since, get, council: JEONJU }).catch(() => []);
    return { drafts: found.filter((m) => m.provisional), error: error.message };
  }
}

/** 의회 사이트의 임시회의록 -> Markdown. 목록을 읽은 뒤 확정됐을 수 있으므로 본문의 임시 표시도 확인한다. */
export function renderSiteDraft(html, meeting) {
  if (html.includes('회의록 파일이 없습니다')) throw new Error('의회 서버에 회의록 파일이 없음');
  const result = renderMarkdown(html, meeting, { sourceUrl: ({ url }) => url, source: '전주시의회 최근회의록' });
  if (!html.includes("id='temporary-minutes-sub-title-line'")) throw new Error('본문에 임시회의록 표시가 없음');
  return result;
}

// ---- 2. 저장과 정식본 교체 ----
/**
 * 정식본과 임시본이 같은 회의인지 보는 값. 위원회 행정사무감사는 임시본만 '행정위원회 행정사무감사'라고 적고, 정식본은 '행정위원회'라고 적되
 * hfile의 세 번째 글자가 H다. 같은 날 같은 차수의 일반 회의가 있을 수 있어(제397회 의회운영위원회) 감사인지도 값에 넣는다.
 * @param {string} stem 파일명에서 문서번호를 뺀 '위원회_차수_날짜'
 */
function meetingKey(stem, id) {
  const isAudit = /^\d{2}H/.test(id) || stem.includes('행정사무감사');
  return `${stem.replace(/^([^_]*위원회)행정사무감사(?=_)/, '$1')}${isAudit ? '|감사' : ''}`;
}

function readDir(dir) {
  const names = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((name) => name.endsWith('.md'));
  return names.map((name) => {
    const [, stem, id] = /^(?:(.*)_)?([^_]*)\.md$/.exec(name);
    return {
      name, id, key: meetingKey(stem ?? '', id),
      isDraft: /^status: 임시회의록$/m.test(fs.readFileSync(path.join(dir, name), 'utf-8').split('\n---\n')[0]),
    };
  });
}

/** 임시본을 지우면 그 번호로 공유된 주소가 어느 회의였는지 알 수 없으므로, 정식본의 id와 임시본의 안건명을 남긴다 (worker/src/goneDrafts.js). */
const REPLACED = path.join(path.dirname(fileURLToPath(import.meta.url)), '../worker/src/replacedMinutes.json');
function recordReplaced(file, dir, { name, id }, to) {
  const records = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : {};
  const { agenda } = parseMinutes(fs.readFileSync(path.join(dir, name), 'utf-8'));
  records[id] = { to, agenda: agenda.map(({ title }) => title) };
  fs.writeFileSync(file, `${JSON.stringify(records, null, 1)}\n`);
}

/** 정식본이 저장된 회의의 임시본을 지운다. 회의명·차수·날짜가 모두 같고 임시 표시가 있는 파일만 지운다. */
function replaceDrafts(dir, replacedFile) {
  const files = readDir(dir);
  const official = new Map(files.filter((f) => !f.isDraft).map((f) => [f.key, f.id]));
  const [replaced, kept] = [true, false].map((isReplaced) => files.filter((f) => f.isDraft && official.has(f.key) === isReplaced));
  for (const draft of replaced) {
    const { name } = draft;
    recordReplaced(replacedFile, dir, draft, official.get(draft.key));
    fs.unlinkSync(path.join(dir, name));
    console.error(`  - 정식본으로 교체: ${name}`);
  }
  return { official, kept };
}

/** 임시본을 정식본으로 교체하고, 정식본이 없는 회의의 임시본을 받아 정식본 수집 결과(result)에 더한다. */
export async function collectDrafts({ session, daesu, result, drafts, get, render, root = MINUTES }) {
  const dir = path.join(root, `제${daesu}대`, `제${session}회`);
  const replacedFile = root === MINUTES ? REPLACED : path.join(root, 'replacedMinutes.json'); // 테스트가 저장소의 파일을 고치지 않게 한다
  const { official, kept: held } = replaceDrafts(dir, replacedFile);
  // 다른 출처에서 이미 받아 둔 임시본이 있으면 같은 회의를 또 받지 않는다.
  const isNeeded = (m) => {
    const key = meetingKey([safe(m.committee), m.cha, m.date].filter(Boolean).join('_'), m.id);
    return !official.has(key) && !held.some((f) => f.key === key && f.id !== m.id);
  };
  const wanted = drafts.filter((m) => m.session === session && m.daesu === daesu && isNeeded(m));
  const { failures } = wanted.length === 0 ? { failures: [] }
    : await collectMeetings({ dir, meetings: wanted, get, urlOf: (m) => m.url ?? viewerUrl(m), render });
  // 본문을 읽고서야 개회식으로 밝혀진 임시본이 정식본과 겹칠 수 있어 다시 본다.
  // 목록에서 사라졌어도 정식본이 없으면 보관 중인 임시본은 그대로 두고 센다.
  const kept = replaceDrafts(dir, replacedFile).kept.length;
  return {
    ...result, found: result.found + kept + failures.length, saved: result.saved + kept,
    ...(kept > 0 ? { drafts: kept } : {}), failures: [...result.failures, ...failures],
  };
}
