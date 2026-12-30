// 회의록 목록과 검색. 자료는 번들이 아니라 정적 자산(scripts/buildMinutesIndex.mjs가 만든다)에서 필요한 조각만 읽는다 (ARCHITECTURE.md 2.12).
// 외부 서버와 Durable Object는 쓰지 않는다. Free 플랜의 CPU 10ms와 요청당 하위 요청 50개에 맞춰 읽는 파일 수를 제한한다.
import { DATA_PATH, FIELDS, LOOSE_LENGTH, chunkAtOf, shardOf, talkWindow, termPattern, wordsOf } from './minutesText.js';
import { ALL, MINUTES_REGIONS } from './regions.js';
import { relatedTermsOf } from './search.js';

export const MEETINGS_PER_PAGE = 30;
export const RESULTS_PER_PAGE = 15; // 결과마다 본문 조각을 하나씩 읽는다
export const MAX_INDEX_FILES = 24;

/** 결과 종류. 한 결과는 한 종류에만 든다. speaker는 발언자 이름에, speech는 발언 내용에만 맞은 발언이다. */
export const KINDS = { agenda: '안건', speaker: '발언자', speech: '발언 내용' };

async function readAsset(assets, name) {
  const res = await assets.fetch(new URL(`https://assets.local${DATA_PATH}/${name}`));
  if (!res.ok) throw new Error(`회의록 자료 ${name}을 읽지 못함 (${res.status})`);
  return res;
}

const tables = new WeakMap(); // 배포마다 고정된 자료라 Worker가 살아 있는 동안 다시 읽지 않는다
/** @returns {Promise<{ docCount: number, meetings: Object[] }>} 날짜 오름차순. start는 그 회의의 첫 문서 번호다. */
export async function loadMeetings(assets) {
  if (!tables.has(assets)) tables.set(assets, await (await readAsset(assets, 'meetings.json')).json());
  return tables.get(assets);
}

const inRegion = (region) => (meeting) => region === ALL || meeting.region === region;

/** 회의 목록 한 페이지, 최신순. page는 1부터 */
export async function listMeetings(assets, { region = ALL, page = 1 }) {
  const { meetings } = await loadMeetings(assets);
  const found = meetings.filter(inRegion(region)).reverse();
  const offset = (page - 1) * MEETINGS_PER_PAGE;
  return { total: found.length, offset, items: found.slice(offset, offset + MEETINGS_PER_PAGE), hasMore: found.length > offset + MEETINGS_PER_PAGE };
}

/** 회의 안 번호 n의 문서와 그 안건명 */
function toDoc(meeting, n, chunk, chunkAt) {
  const entry = chunk.docs[n - meeting.chunkStarts[chunkAt]];
  const agenda = (entry.agenda ?? []).map((at) => ({ n: at, title: chunk.agenda[at] }));
  return { id: `${meeting.id}-${n}`, meeting, n, ...entry, isAgenda: entry.speaker === undefined, agenda };
}

const readChunk = async (assets, meeting, at) => (await readAsset(assets, `text/${meeting.id}-${at}.json`)).json();

/** 발언이나 안건 하나. 없으면 null */
export async function getDoc(assets, meetingId, n) {
  const { docCount, meetings } = await loadMeetings(assets);
  const at = meetings.findIndex(({ id }) => id === meetingId);
  if (at < 0 || meetings[at].start + n >= (meetings[at + 1]?.start ?? docCount)) return null;
  const chunkAt = chunkAtOf(meetings[at], n);
  const hasNext = meetings[at].start + n + 1 < (meetings[at + 1]?.start ?? docCount);
  return { ...toDoc(meetings[at], n, await readChunk(assets, meetings[at], chunkAt), chunkAt), hasNext };
}

/**
 * 안건 하나를 논의한 발언들. 아주 긴 논의는 앞부분만 준다.
 * @param {Object} doc getDoc()의 안건
 * @returns {Promise<{ speeches: Object[], next: number|null }>} next는 보여주지 못한 첫 발언의 번호
 */
export async function getTalk(assets, { meeting, talk = [] }) {
  const { shown, next } = talkWindow(meeting, talk);
  const chunkAts = [...new Set(shown.map((n) => chunkAtOf(meeting, n)))];
  const chunks = new Map(await Promise.all(chunkAts.map(async (at) => [at, await readChunk(assets, meeting, at)])));
  const speeches = shown.map((n) => {
    const at = chunkAtOf(meeting, n);
    return toDoc(meeting, n, chunks.get(at), at);
  });
  return { speeches, next };
}

/** 회의 하나와 그 안건들. 없으면 null */
export async function getMeeting(assets, meetingId) {
  const { docCount, meetings } = await loadMeetings(assets);
  const at = meetings.findIndex(({ id }) => id === meetingId);
  if (at < 0) return null;
  const meeting = meetings[at];
  const chunkCount = meeting.agendaCount > 0 ? chunkAtOf(meeting, meeting.agendaCount - 1) + 1 : 0;
  const chunks = await Promise.all(Array.from({ length: chunkCount }, (_, i) => readChunk(assets, meeting, i)));
  const agenda = chunks.flatMap((chunk, i) => chunk.docs.map((_, k) => toDoc(meeting, meeting.chunkStarts[i] + k, chunk, i))).slice(0, meeting.agendaCount);
  return { meeting, agenda, speechCount: (meetings[at + 1]?.start ?? docCount) - meeting.start - meeting.agendaCount };
}

/** 검색어의 낱말을 색인에 맞게 다듬는다. 기호에서 나누고 한 글자는 뺀다. */
export const toTerms = (tokens) => [...new Set(tokens.flatMap(wordsOf).filter((word) => word.length > 1))];

/** 회의록에서 찾을 수 없는 까닭. 찾을 수 있으면 null. 회의록이 없는 지역이거나, 낱말이 모두 한 글자다. */
export function minutesSkipReason(terms, region) {
  if (region !== ALL && !MINUTES_REGIONS.includes(region)) return 'region';
  return terms.length === 0 ? 'short' : null;
}

/**
 * 읽을 두 글자 묶음을 정한다. 찾는 말을 먼저 넣고, 파일 수가 남는 만큼만 관련 용어를 넣는다.
 * 아주 긴 말은 묶음을 띄엄띄엄 쓴다. 덜 정확해진 만큼은 본문을 읽을 때 걸러진다.
 */
function planTerms(terms) {
  const shards = new Set();
  const plan = terms.map((term) => ({ term, direct: null, related: [] }));
  const pairsOf = (term, max) => {
    const pairs = Array.from({ length: term.length - 1 }, (_, i) => [term[i], term[i + 1]]);
    if (pairs.length <= max) return pairs;
    return Array.from({ length: max }, (_, i) => pairs[Math.round(i * (pairs.length - 1) / Math.max(1, max - 1))]);
  };
  const add = (term, max) => {
    const pairs = pairsOf(term, max);
    const needed = new Set([...shards, ...pairs.map((pair) => shardOf(...pair))]);
    if (needed.size > MAX_INDEX_FILES) return null;
    for (const shard of needed) shards.add(shard);
    return { term, pairs };
  };
  const share = Math.max(1, Math.floor(MAX_INDEX_FILES / terms.length));
  for (const item of plan) item.direct = add(item.term, share);
  for (const item of plan) item.related = relatedTermsOf(item.term).map((term) => add(term, Infinity)).filter(Boolean);
  return { plan, shards: [...shards] };
}

/** 색인 파일에서 묶음이 있는 문서 번호를 꺼낸다. */
function openShard(buffer) {
  const bytes = new Uint8Array(buffer);
  const headerLength = new DataView(buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLength)));
  return (key) => {
    if (!Object.hasOwn(header, key)) return [];
    let at = 4 + headerLength + header[key][0];
    const end = at + header[key][1];
    const docs = [];
    let doc = 0;
    while (at < end) {
      let gap = 0;
      let shift = 0;
      let byte;
      do { byte = bytes[at++]; gap |= (byte & 127) << shift; shift += 7; } while (byte & 128);
      doc += gap;
      docs.push(doc);
    }
    return docs;
  };
}

/** 오름차순 두 목록에 모두 있는 것 */
function intersect(a, b) {
  const both = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { both.push(a[i]); i++; j++; } else if (a[i] < b[j]) i++; else j++;
  }
  return both;
}

function union(a, b) {
  if (b.length === 0) return a;
  const all = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    const next = j >= b.length || a[i] <= b[j] ? a[i] : b[j];
    if (a[i] === next) i++;
    if (b[j] === next) j++;
    all.push(next);
  }
  return all;
}

const [IN_TEXT, IN_SPEAKER, IN_AGENDA, RELATED] = [1, 2, 4, 8];

/** 낱말 하나가 어느 문서의 어디에 맞았는지 표시한다. 관련 용어로 맞은 것은 RELATED만 켠다. */
function markDocs({ direct, related }, docCount, docsOf) {
  const marks = new Uint8Array(docCount);
  const find = ({ term, pairs }, field) => {
    const lists = pairs.map(([a, b]) => {
      const inWord = docsOf(a, b, `${field}${a}${b}`);
      return term.length >= LOOSE_LENGTH ? union(inWord, docsOf(a, b, `${field}${a} ${b}`)) : inWord;
    }).sort((a, b) => a.length - b.length);
    return lists.reduce((found, list) => (found.length > 0 ? intersect(found, list) : found));
  };
  if (direct) {
    for (const [field, mark] of [[FIELDS.text, IN_TEXT], [FIELDS.speaker, IN_SPEAKER], [FIELDS.agenda, IN_AGENDA]]) {
      for (const doc of find(direct, field)) marks[doc] |= mark;
    }
  }
  for (const term of related) for (const field of [FIELDS.text, FIELDS.agenda]) for (const doc of find(term, field)) marks[doc] |= RELATED;
  return marks;
}

const SNIPPET_BEFORE = 50;
const SNIPPET_LENGTH = 180;

/** 처음 맞은 곳 둘레의 글. 맞은 곳이 없으면(발언자 이름에 맞은 경우) 앞부분 */
export function snippetOf(text, pattern) {
  const at = Math.max(0, text.search(pattern) - SNIPPET_BEFORE);
  const cut = text.slice(at, at + SNIPPET_LENGTH).replace(/\s+/g, ' ').trim();
  return `${at > 0 ? '…' : ''}${cut}${at + SNIPPET_LENGTH < text.length ? '…' : ''}`;
}

/** 색인은 두 글자씩만 보므로 원문으로 다시 확인한다. 어느 낱말이라도 실제로 없으면 null */
function toResult(doc, plan) {
  const { title = '', speaker = '', text = '' } = doc;
  const has = (term, where) => where.some((value) => termPattern([term]).test(value));
  const relatedTerms = [];
  for (const { term, related } of plan) {
    if (has(term, [title, speaker, text])) continue;
    const found = related.map((item) => item.term).filter((word) => has(word, [title, text]));
    if (found.length === 0) return null;
    relatedTerms.push(...found);
  }
  const shown = [...plan.map(({ term }) => term), ...relatedTerms];
  return { ...doc, text: undefined, matchedTerms: [...new Set(relatedTerms)], shownTerms: shown, snippet: doc.isAgenda ? '' : snippetOf(text, termPattern(shown)) };
}

/**
 * 모든 낱말이 맞는 안건과 발언을 찾는다. 찾은 말이 그대로 나온 것을 먼저, 관련 용어로 맞은 것을 뒤에 두고,
 * 각각 최신 회의부터, 한 회의 안에서는 진행 순서대로 준다.
 * @param {string[]} terms toTerms() 결과
 * @param {{ region?: string, kind?: string|null, page?: number }} options kind는 KINDS의 키. 없으면 모두
 * @returns {Promise<Object>} counts는 { [지역|'전체']: { [종류]: 건수 } }. 색인으로 센 값이라 세 글자 이상인 말은 실제보다 조금 많을 수 있다(isEstimate).
 */
export async function searchMinutes(assets, terms, { region = ALL, kind = null, page = 1 }) {
  const { plan, shards } = planTerms(terms);
  const [{ docCount, meetings }, ...opened] = await Promise.all([
    loadMeetings(assets), ...shards.map(async (shard) => [shard, openShard(await (await readAsset(assets, `index/${shard}.bin`)).arrayBuffer())]),
  ]);
  const readers = new Map(opened);
  const marks = plan.map((item) => markDocs(item, docCount, (a, b, key) => readers.get(shardOf(a, b))(key)));

  const counts = Object.fromEntries([ALL, ...MINUTES_REGIONS].map((name) => [name, Object.fromEntries(Object.keys(KINDS).map((key) => [key, 0]))]));
  const direct = [];
  const related = [];
  for (let at = meetings.length - 1; at >= 0; at--) {
    const { start, agendaCount, region: meetingRegion } = meetings[at];
    const end = meetings[at + 1]?.start ?? docCount;
    const isWanted = region === ALL || region === meetingRegion;
    for (let doc = start; doc < end; doc++) {
      let where = 0;
      let isDirect = true;
      for (const mark of marks) {
        if (mark[doc] === 0) { where = 0; break; }
        where |= mark[doc];
        isDirect &&= mark[doc] !== RELATED;
      }
      if (where === 0) continue;
      const found = doc < start + agendaCount ? 'agenda' : where & IN_SPEAKER ? 'speaker' : 'speech';
      counts[ALL][found]++;
      counts[meetingRegion][found]++;
      if (isWanted && (!kind || kind === found)) (isDirect ? direct : related).push([at, doc - start]);
    }
  }

  const matches = [...direct, ...related];
  const offset = (page - 1) * RESULTS_PER_PAGE;
  const chunks = new Map();
  const rows = matches.slice(offset, offset + RESULTS_PER_PAGE).map(([at, n]) => {
    const chunkAt = chunkAtOf(meetings[at], n);
    const key = `${at}-${chunkAt}`;
    if (!chunks.has(key)) chunks.set(key, readChunk(assets, meetings[at], chunkAt));
    return { meeting: meetings[at], n, chunkAt, chunk: chunks.get(key) };
  });
  const items = await Promise.all(rows.map(async ({ meeting, n, chunkAt, chunk }) => toResult(toDoc(meeting, n, await chunk, chunkAt), plan)));
  return {
    total: matches.length, isEstimate: terms.some((term) => term.length > 2) || plan.some((item) => item.related.length > 0), counts, offset,
    items: items.filter(Boolean), hasMore: matches.length > offset + RESULTS_PER_PAGE,
    relatedTerms: [...new Set(plan.flatMap((item) => item.related.map(({ term }) => term)))],
  };
}
