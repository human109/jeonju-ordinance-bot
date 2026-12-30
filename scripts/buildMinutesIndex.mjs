// minutes/ 회의록 전체에서 "회의록" 탭(/minutes)의 자료를 만든다: 회의 목록, 발언·안건 조각, 두 글자 묶음 색인 (ARCHITECTURE.md 2.12).
// 네트워크를 쓰지 않고 minutes/는 읽기만 한다. 결과는 Worker 번들이 아니라 정적 자산으로 올라가며 커밋하지 않는다.
// 사용: node scripts/buildMinutesIndex.mjs               worker/assets/minutes-data/ 다시 만들기
//       node scripts/buildMinutesIndex.mjs --if-changed  회의록이나 만드는 규칙이 바뀐 때만 (wrangler가 배포와 dev 직전에 실행)
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_PATH, FIELDS, SHARD_COUNT, gramsOf, shardOf } from '../worker/src/minutesText.js';
import { MINUTES_REGIONS } from '../worker/src/regions.js';
import { isJeonjuMinutes, readDecisions } from './extractBills.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MINUTES = path.join(ROOT, 'minutes');
const OUTPUT = path.join(ROOT, 'worker/assets', DATA_PATH);
const RULES = ['scripts/buildMinutesIndex.mjs', 'scripts/extractBills.mjs', 'worker/src/minutesText.js', 'worker/src/bills.js'];

const CHUNK_BYTES = 24 * 1024; // 검색 결과 한 건마다 조각 하나를 읽으므로 작게 나눈다
const MAX_FILES = 20000; // Workers Free의 정적 자산 파일 수
const MAX_SPEAKER_LENGTH = 30; // 이보다 길면 원문에서 발언이 발언자 자리에 잘못 들어간 것이다

/** 머리말의 region과 화면·주소에 쓰는 지역 이름(worker/src/regions.js). 전주 회의록에는 region이 없다. */
const REGION_NAMES = { 완주군: '완주', 전북특별자치도: '전북' };

/** 안건명 끝의 (시장제출), (○○ 의원 발의)를 제출자로 뗀다. */
function parseAgendaTitle(text) {
  const [, title, notes] = /^(.*?)((?:\([^()]*(?:제출|발의|위원회안)\))*)$/.exec(text.trim());
  return { title: title.trim(), proposer: /^\(([^()]*)\)/.exec(notes)?.[1] ?? '' };
}

// 전북 회의록에만 있는 표기. 전주·완주에 적용하면 이미 공유된 발언 주소의 번호가 밀릴 수 있어 따로 둔다.
/** (○○ 의원 발의, 찬성의원 7명), (의장 제의), (○○위원장 제안)도 제출자다. 그 뒤의 (계속)과 소관 부서는 안건명에 남기고 줄임점(····)은 버린다. */
function parseJeonbukAgendaTitle(text) {
  const note = String.raw`\([^()]*(?:제출|발 ?의|제의|제안|위원회안|, ?찬 ?성 ?(?:의 ?원|위원) ?\d+ ?명)\)`;
  const [, title, notes = '', rest = ''] = new RegExp(`^(.*?)(?:((?:${note})+)(\\(계속\\)|[- ].+)?·*)?$`).exec(text.trim());
  return { title: `${title.trim()}${rest}`, proposer: /^\(([^()]*)\)/.exec(notes)?.[1] ?? '' };
}
/** 목록, 본문 제목, 의결 선포에서 조금씩 다르게 적은 안건명을 맞춰 볼 때 쓰는 이름. 괄호와 기호를 빼고 '2026년도'는 '2026년'으로 본다. */
const bareName = (text) => text.replace(/\([^()]*\)/g, '').replace(/(\d{4})년도/g, '$1년').replace(/[^\p{L}\p{N}]/gu, '');
/**
 * 의결 결과. 도의회 위원회는 번호 없이 "○○ 조례안은 원안대로 가결되었음을 선포합니다"라고 하므로 안건명으로도 찾는다.
 * 번호나 안건명이 안건 하나와 정확히 맞을 때만 적는다. "위원장에게 위임하자는 안이 가결" 같은 절차 의결은 안건의 결과가 아니다.
 * @returns {Map<number, string>} agenda 배열의 위치별 결과
 */
function readJeonbukResults(body, agenda) {
  const names = agenda.map(({ title }) => bareName(title));
  const results = new Map();
  for (const line of body.split('\n')) {
    if (!/(가결|의결|부결)\s*되었음을 선포/.test(line) || /위임하/.test(line)) continue;
    const text = bareName(line);
    const numbers = new Set([...line.matchAll(/의사일정 제(\d+)항/g)].map((m) => Number(m[1])));
    const isNamed = (name) => {
      const at = name ? text.indexOf(name) : -1;
      return at >= 0 && /(?:^|므로|면|때문에|소관)$/.test(text.slice(0, at)) && /^(?:은|는|에서|에대해서)/.test(text.slice(at + name.length));
    };
    const found = agenda.flatMap(({ no }, i) => ((numbers.size > 0 ? numbers.size === 1 && numbers.has(no) : isNamed(names[i])) ? [i] : []));
    if (found.length !== 1) continue;
    results.set(found[0], /부결\s*되었음/.test(line) ? '부결' : /수정(?:안|\s*가결|의결|하고)/.test(line) ? '수정가결' : /원안/.test(line) ? '원안가결' : '가결');
  }
  return results;
}
/** 끝부분 명단의 제목(○ 출석위원). 인원수가 없고, 발언자와 달리 ○ 뒤를 띄우며 이름이 없다. */
const JEONBUK_ROSTER = /^\*\*○ (?:\S+|위원 아닌 의원)\*\*\s*$/;
/** 전주 임시본의 명단 제목. 정식본은 늘 ○출석위원(9인)처럼 인원수를 적지만 임시본은 대부분 적지 않는다. */
const DRAFT_ROSTER = /^(?:출석(?:의원|위원|전문위원|공무원)|기타참석자|회의록서명)$/;
/** 폐회 중에 연 회의는 committee가 '폐회중'뿐이라 어느 위원회인지 회의록 종류에서 찾는다. */
const committeeOf = ({ committee, docType = '' }) => (committee === '폐회중' && docType ? `${docType.replace(/회의록$/, '')}(폐회중)` : committee);

const cleanLine = (line) => line.replace(/\*\*/g, '').trim().replace(/^\*(.+)\*$/, '$1');

/**
 * 회의록 한 건을 안건과 발언으로 나눈다. 발언은 발언자나 안건이 바뀌는 곳에서 끊는다.
 * @returns {{ id: string, region: string, agenda: Object[], speeches: { speaker: string, agenda: number[], text: string }[] }} speeches의 agenda는 agenda 배열의 위치
 */
export function parseMinutes(markdown) {
  const end = markdown.indexOf('\n---\n');
  const meta = Object.fromEntries([...markdown.slice(0, end).matchAll(/^(\w+): (.*)$/gm)].map((m) => [m[1], m[2].trim()]));
  const body = markdown.slice(end + 5);
  const region = REGION_NAMES[meta.region] ?? '전주';
  const isJeonbuk = region === '전북';
  const parseTitle = isJeonbuk ? parseJeonbukAgendaTitle : parseAgendaTitle;
  const listOf = (heading) => new RegExp(`^## ${heading}[^\\n]*\\n((?:- .*\\n?)+)`, 'm').exec(body)?.[1] ?? '';
  const listed = listOf(isJeonbuk ? '(?:부의된|심사된) ?안건' : '(?:부의된|심사된) 안건') || listOf('의사일정');

  const agenda = [];
  const positions = new Map();
  const opened = new Set(); // 본문 제목이 나온 안건
  const addAgenda = (line, isHeading = false) => {
    const [, number, text] = /^(?:(\d+)\.|o(?=\s))?\s*(.*)$/.exec(line.trim());
    const { title, proposer } = parseTitle(text.replace(/^- /, ''));
    if (!title) return null;
    const key = `${number ?? ''}|${isJeonbuk && number ? bareName(title) : title.replace(/\s/g, '')}`;
    if (isJeonbuk && isHeading && number && !positions.has(key)) {
      // 도의회의 안건 목록은 글자가 잘리거나 틀린 곳이 있다. 번호가 같은 안건이 하나면 같은 안건으로 보고 온전한 본문 제목을 쓴다.
      const same = agenda.flatMap(({ no }, i) => (no === Number(number) ? [i] : []));
      if (same.length === 1 && !opened.has(same[0])) {
        Object.assign(agenda[same[0]], { title, proposer });
        positions.set(key, same[0]);
      }
    }
    if (!positions.has(key)) positions.set(key, agenda.push({ no: number ? Number(number) : null, title, proposer, result: null }) - 1);
    if (isHeading) opened.add(positions.get(key));
    return positions.get(key);
  };
  for (const [, line] of listed.matchAll(/^- (.+)$/gm)) addAgenda(line);

  const speeches = [];
  let speaker = null;
  let current = [];
  let lines = [];
  let headingsOpen = false; // 이어진 제목은 함께 상정한 안건이다
  const flush = () => {
    const text = lines.join('\n').trim();
    const isTime = isJeonbuk && /^\(\d+시\s?\d+분[^()]*\)$/.test(text); // 안건 제목 뒤의 (15시03분)은 앞 발언자의 말이 아니다
    if (speaker && text && !isTime) speeches.push({ speaker, agenda: current, text });
    lines = [];
  };
  for (const line of body.split('\n')) {
    const said = /^\*\*○\s*(.+?)\s*\*\*\s*$/.exec(line)?.[1].replace(/^○\s*/, '');
    if (said && said.length <= MAX_SPEAKER_LENGTH) {
      flush();
      const isRoster = /\(\d+(인|명)\)$/.test(said) || (isJeonbuk && JEONBUK_ROSTER.test(line))
        || (region === '전주' && Boolean(meta.status) && DRAFT_ROSTER.test(said));
      speaker = isRoster ? null : said; // 끝부분의 출석·서명 명단은 발언이 아니다
      headingsOpen = false;
    } else if (line.startsWith('### ')) {
      flush();
      const at = addAgenda(line.slice(4), true);
      current = [...new Set([...(headingsOpen ? current : []), ...(at === null ? [] : [at])])];
      headingsOpen = true;
    } else if (line.trim() && line.trim() !== '---') {
      if (speaker) headingsOpen = false;
      lines.push(cleanLine(line));
    }
  }
  flush();

  if (isJeonbuk) {
    for (const [at, result] of readJeonbukResults(body, agenda)) agenda[at].result = result;
  } else {
    const numbered = agenda.filter(({ no }) => no !== null);
    const { results } = readDecisions(body, region === '완주' ? numbered : []);
    // 같은 번호가 둘이면(오전·오후로 나눈 회의 등) 어느 안건의 결과인지 알 수 없어 적지 않는다.
    for (const item of numbered) if (numbered.filter(({ no }) => no === item.no).length === 1) item.result = results.get(item.no) ?? null;
  }
  return {
    id: meta.hfile ?? meta.docId, region, date: meta.date, session: Number(meta.session),
    committee: isJeonbuk ? committeeOf(meta) : meta.committee, cha: meta.cha ?? '', isDraft: Boolean(meta.status), url: meta.sourceUrl, agenda, speeches,
  };
}

/**
 * 안건마다 논의한 구간들. 번호는 회의 안 번호(발언 주소의 번호)이고, 안건으로 되돌아온 회의는 구간이 여럿이다.
 * 일괄 상정한 안건은 정식본에 첫 안건의 제목만 있으므로 바로 앞 번호의 구간을 쓴다. 그 구간(또는 바로 앞 발언)에서 안건명을
 * 실제로 부르지 않았으면 다루지 않은 안건일 수 있어 빈 목록을 준다.
 * @param {Object} meeting parseMinutes() 결과
 * @returns {number[][][]} agenda와 같은 순서. [[첫 번호, 끝 번호], ...]
 */
export function talksOf({ agenda, speeches }) {
  const own = agenda.map(() => []);
  speeches.forEach((speech, i) => { for (const at of speech.agenda) own[at].push(i); });
  const batchOf = ({ no, title }) => {
    const before = agenda.flatMap((item, at) => (no !== null && item.no !== null && item.no < no && own[at].length > 0 ? [at] : []));
    const nearest = Math.max(...before.map((at) => agenda[at].no));
    const found = before.filter((at) => agenda[at].no === nearest);
    if (found.length !== 1) return [];
    const said = own[found[0]];
    const name = bareName(title);
    return name && [said[0] - 1, ...said].some((i) => bareName(speeches[i]?.text ?? '').includes(name)) ? said : [];
  };
  return agenda.map((item, at) => {
    const runs = [];
    for (const i of own[at].length > 0 ? own[at] : batchOf(item)) {
      const n = agenda.length + i;
      if (runs.at(-1)?.[1] === n - 1) runs.at(-1)[1] = n; else runs.push([n, n]);
    }
    return runs;
  });
}

/**
 * 회의 하나의 안건과 발언을 순서대로 본문 조각에 나눠 담는다. 안건에는 논의 구간(talk)을 붙인다.
 * @returns {{ start: number, agenda: Object, docs: Object[], size: number }[]} start는 첫 문서의 회의 안 번호, agenda는 조각에 나온 { 안건 위치: 안건명 }
 */
export function chunksOf({ agenda, speeches }) {
  const talks = talksOf({ agenda, speeches });
  const chunks = [];
  [...agenda.map((item, at) => ({ ...item, talk: talks[at] })), ...speeches].forEach((entry, n) => {
    const size = Buffer.byteLength(JSON.stringify(entry));
    if (chunks.length === 0 || chunks.at(-1).size + size > CHUNK_BYTES) chunks.push({ start: n, agenda: {}, docs: [], size: 0 });
    const chunk = chunks.at(-1);
    for (const at of entry.agenda ?? []) chunk.agenda[at] = agenda[at].title;
    chunk.docs.push(entry);
    chunk.size += size;
  });
  return chunks;
}

/** 문서 번호 목록을 앞 번호와의 차이로 줄여 쌓는다 (가변 길이 정수). */
class Posting {
  bytes = new Uint8Array(8);
  length = 0;
  last = 0;
  add(doc) {
    let gap = doc - this.last;
    this.last = doc;
    if (this.length + 5 > this.bytes.length) {
      const grown = new Uint8Array(this.bytes.length * 2);
      grown.set(this.bytes);
      this.bytes = grown;
    }
    while (gap > 127) { this.bytes[this.length++] = (gap & 127) | 128; gap >>>= 7; }
    this.bytes[this.length++] = gap;
  }
}

/** 색인 파일: [머리말 길이 4바이트][머리말 JSON { 묶음: [시작, 길이] }][문서 번호 목록들] */
function encodeShard(postings) {
  const header = {};
  let offset = 0;
  for (const [key, { length }] of postings) { header[key] = [offset, length]; offset += length; }
  const json = Buffer.from(JSON.stringify(header));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(json.length);
  return Buffer.concat([size, json, ...postings.map(([, { bytes, length }]) => bytes.subarray(0, length))]);
}

/**
 * @param {string[]} markdowns 회의록 원문들
 * @param {(name: string, data: Buffer|string) => void} write 파일 하나를 받는다
 * @returns {Object} 건수 요약
 */
export function buildIndex(markdowns, write) {
  const meetings = markdowns.map(parseMinutes)
    .sort((a, b) => a.date.localeCompare(b.date) || a.region.localeCompare(b.region) || a.committee.localeCompare(b.committee)
      || a.cha.localeCompare(b.cha) || a.id.localeCompare(b.id));
  const ids = new Set(meetings.map(({ id }) => id));
  if (ids.size !== meetings.length || [...ids].some((id) => !/^\w+$/.test(id))) throw new Error('회의 id가 없거나 겹칩니다');

  const shards = Array.from({ length: SHARD_COUNT }, () => new Map());
  const index = (doc, field, text) => {
    for (const gram of gramsOf(text)) {
      const shard = shards[shardOf(gram[0], gram.at(-1))];
      const key = field + gram;
      if (!shard.has(key)) shard.set(key, new Posting());
      shard.get(key).add(doc);
    }
  };

  let doc = 0;
  let files = 0;
  let speechCount = 0;
  const table = meetings.map(({ agenda, speeches, ...meeting }) => {
    const start = doc;
    const chunks = chunksOf({ agenda, speeches });
    chunks.forEach((chunk, i) => write(`text/${meeting.id}-${i}.json`, JSON.stringify({ agenda: chunk.agenda, docs: chunk.docs })));
    files += chunks.length;
    for (const { title } of agenda) index(doc++, FIELDS.agenda, title);
    for (const { speaker, text } of speeches) {
      index(doc, FIELDS.speaker, speaker);
      index(doc++, FIELDS.text, text);
    }
    speechCount += speeches.length;
    return { ...meeting, start, agendaCount: agenda.length, chunkStarts: chunks.map((chunk) => chunk.start) };
  });
  write('meetings.json', JSON.stringify({ docCount: doc, meetings: table }));
  shards.forEach((shard, i) => write(`index/${i}.bin`, encodeShard([...shard])));
  const countOf = (region) => meetings.filter((m) => m.region === region);
  return {
    meetings: meetings.length, agenda: doc - speechCount, speeches: speechCount, files: files + 1 + SHARD_COUNT,
    regions: Object.fromEntries(MINUTES_REGIONS.map((region) => [region, {
      meetings: countOf(region).length, agenda: countOf(region).reduce((n, m) => n + m.agenda.length, 0), speeches: countOf(region).reduce((n, m) => n + m.speeches.length, 0),
    }])),
  };
}

/** 탭에 넣을 회의록: 전주(제N대/), 완주(완주군/제N대/), 전북(전북특별자치도/제N대/). 수집현황.md는 회의록이 아니다. */
export const isMinutes = (file) => isJeonjuMinutes(file.replace(/^(?:완주군|전북특별자치도)[\\/]/, ''));

export async function readAllMinutes() {
  const files = (await fs.readdir(MINUTES, { recursive: true })).filter(isMinutes).sort();
  return Promise.all(files.map((file) => fs.readFile(path.join(MINUTES, file), 'utf-8')));
}

async function main() {
  const markdowns = await readAllMinutes();
  const hash = createHash('sha256');
  for (const rule of RULES) hash.update(await fs.readFile(path.join(ROOT, rule)));
  for (const markdown of markdowns) hash.update(markdown).update('\0');
  const fingerprint = hash.digest('hex');
  const stamp = path.join(ROOT, 'worker/assets/.minutes-fingerprint');
  if (process.argv.includes('--if-changed') && await fs.readFile(stamp, 'utf-8').catch(() => '') === fingerprint) {
    console.log('회의록 색인: 바뀐 것이 없어 그대로 씁니다.');
    return;
  }
  await fs.rm(stamp, { force: true }); // 만들다 멈추면 다음에 다시 만들게 한다
  await fs.rm(OUTPUT, { recursive: true, force: true });
  for (const dir of ['text', 'index']) await fs.mkdir(path.join(OUTPUT, dir), { recursive: true });
  const sizes = {};
  let writing = [];
  const pending = [];
  const summary = buildIndex(markdowns, (name, data) => {
    const kind = name.split('/')[0];
    sizes[kind] = (sizes[kind] ?? 0) + Buffer.byteLength(data);
    pending.push([name, data]);
  });
  if (summary.files > MAX_FILES) throw new Error(`정적 자산 파일이 ${summary.files}개로 Free 한도(${MAX_FILES})를 넘습니다. CHUNK_BYTES를 늘리세요.`);
  for (const [name, data] of pending) {
    writing.push(fs.writeFile(path.join(OUTPUT, name), data));
    if (writing.length >= 200) { await Promise.all(writing); writing = []; }
  }
  await Promise.all(writing);
  await fs.writeFile(path.join(ROOT, 'worker/assets/.assetsignore'), '.minutes-fingerprint\n.assetsignore\n');
  await fs.writeFile(stamp, fingerprint);
  const mb = (bytes) => `${(bytes / 1e6).toFixed(1)}MB`;
  const { regions } = summary;
  console.log(`회의록 ${summary.meetings}건 -> 안건 ${summary.agenda}건, 발언 ${summary.speeches}건, 파일 ${summary.files}개`);
  for (const [region, n] of Object.entries(regions)) console.log(`  ${region}: 회의 ${n.meetings}건, 안건 ${n.agenda}건, 발언 ${n.speeches}건`);
  console.log(`  회의 목록 ${mb(sizes['meetings.json'])}, 본문 조각 ${mb(sizes.text)}, 색인 ${mb(sizes.index)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
