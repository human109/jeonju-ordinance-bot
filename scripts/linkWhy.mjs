// "왜 바뀌었나" 요약의 근거 인용과 관련 회의를 회의록 탭의 논의 위치에 이어 worker/src/minutesAnchors.json을 만든다 (ARCHITECTURE.md 2.7).
// Worker가 요약을 보여줄 때마다 회의록 본문을 뒤지지 않도록 미리 찾아 둔다. 네트워크를 쓰지 않고 minutes/는 읽기만 한다.
// 사용: node scripts/linkWhy.mjs [--verbose]   (npm run minutes:build와 node scripts/reviewWhy.mjs도 함께 실행한다)
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { meetingsOfBill, minutesIdOf } from '../worker/src/bills.js';
import { talkWindow } from '../worker/src/minutesText.js';
import { evidenceOf, whyKey } from '../worker/src/why.js';
import { chunksOf, parseMinutes, readAllMinutes, talksOf } from './buildMinutesIndex.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ANCHORS_FILE = path.join(ROOT, 'worker/src/minutesAnchors.json');

/**
 * @param {Object[]} summaries why.json
 * @param {Object[]} bills bills.json
 * @param {string[]} markdowns 회의록 원문들. 요약과 안건이 있는 회의만 골라 쓴다
 * @returns {{ anchors: { agenda: Object, quotes: Object }, unlinked: string[], speechOnly: string[], stats: Object }}
 *  anchors.agenda는 { [회의 id]: { [안건명]: 주소 } }, quotes는 { [요약 키]: 근거 순서대로의 주소 }. 주소는 '/minutes/' 뒤의 값이다.
 */
export function buildAnchors(summaries, bills, markdowns) {
  const needed = new Set(bills.map(({ url }) => minutesIdOf(url)));
  const mine = markdowns.filter((md) => needed.has(/^(?:hfile|docId): (.+)$/m.exec(md)?.[1].trim()));
  const meetings = new Map(mine.map(parseMinutes).map((meeting) => {
    const chunkStarts = chunksOf(meeting).map(({ start }) => start);
    return [meeting.id, { ...meeting, windows: talksOf(meeting).map((talk) => talkWindow({ chunkStarts }, talk)) }];
  }));

  /** 안건명이 같은 안건의 번호. 여럿이면 논의가 있는 것 */
  const agendaAt = ({ agenda, windows }, title) => {
    const same = agenda.flatMap((item, at) => (item.title === title ? [at] : []));
    return same.find((at) => windows[at].shown.length > 0) ?? same[0] ?? -1;
  };

  const agenda = {};
  const stats = { bills: bills.length, talks: 0, agendaOnly: 0, summaries: summaries.length, linkedSummaries: 0, evidence: 0, inTalk: 0, speechOnly: 0 };
  for (const { url, title } of bills) {
    const meeting = meetings.get(minutesIdOf(url));
    const at = meeting ? agendaAt(meeting, title) : -1;
    if (at < 0) continue;
    const hasTalk = meeting.windows[at].shown.length > 0;
    stats[hasTalk ? 'talks' : 'agendaOnly']++;
    (agenda[meeting.id] ??= {})[title] = `${meeting.id}-${at}${hasTalk ? '#talk' : ''}`;
  }

  const unlinked = [];
  const speechOnly = []; // 안건 제목 밖(심사보고 등)이거나 논의가 길어 안건 화면에 나오지 않는 발언
  const quotes = {};
  for (const summary of summaries) {
    const key = whyKey(summary);
    // 위원회와 본회의가 안건명을 조금 다르게 적기도 해서 회의마다의 안건명을 쓴다.
    const plenary = bills.find((bill) => bill.committee === '본회의' && bill.date === summary.date && bill.title === summary.title);
    const titles = new Map((plenary ? meetingsOfBill(plenary, bills) : []).map(({ url, billTitle }) => [minutesIdOf(url), billTitle]));
    quotes[key] = evidenceOf(summary).map(({ hfile, speaker, quote }) => {
      stats.evidence++;
      const meeting = meetings.get(hfile);
      const said = (meeting?.speeches ?? []).flatMap((speech, i) => (speech.speaker === speaker.trim() && speech.text.includes(quote) ? [meeting.agenda.length + i] : []));
      if (said.length === 0) { unlinked.push(`${key}: ${speaker}: ${quote}`); return null; }
      const at = agendaAt(meeting, titles.get(hfile) ?? summary.title);
      const inTalk = at < 0 ? undefined : said.find((n) => meeting.windows[at].shown.includes(n));
      stats[inTalk === undefined ? 'speechOnly' : 'inTalk']++;
      if (inTalk === undefined) speechOnly.push(`${hfile}-${said[0]} (안건 ${at}, 구간 ${JSON.stringify(talksOf(meeting)[at])}) ${key}`);
      return inTalk === undefined ? `${hfile}-${said[0]}` : `${hfile}-${at}#s${inTalk}`;
    });
    if (quotes[key].length > 0 && quotes[key].every(Boolean)) stats.linkedSummaries++;
  }
  return { anchors: { agenda, quotes }, unlinked, speechOnly, stats };
}

export const renderAnchors = (anchors) => `${JSON.stringify(anchors, null, 1)}\n`;

/** 파일을 다시 쓰고 건수를 알린다. 잇지 못한 인용이 있으면 종료 코드를 1로 둔다. */
export async function writeAnchors() {
  const readJson = async (file) => JSON.parse(await fs.readFile(path.join(ROOT, 'worker/src', file), 'utf-8'));
  const { anchors, unlinked, speechOnly, stats } = buildAnchors(await readJson('why.json'), await readJson('bills.json'), await readAllMinutes());
  await fs.writeFile(ANCHORS_FILE, renderAnchors(anchors));
  console.log(`논의 링크: 요약 ${stats.summaries}건 중 근거가 모두 이어진 것 ${stats.linkedSummaries}건, 인용 ${stats.evidence}개 중 안건 논의 안 ${stats.inTalk}개, 발언 화면 ${stats.speechOnly}개`);
  console.log(`  안건 ${stats.bills}건 중 논의 구간 있음 ${stats.talks}건, 안건 화면만 ${stats.agendaOnly}건`);
  if (process.argv.includes('--verbose')) for (const line of speechOnly) console.log(`  발언 화면: ${line}`);
  if (unlinked.length > 0) {
    console.error(`잇지 못한 인용 ${unlinked.length}개:\n${unlinked.join('\n')}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await writeAnchors();
