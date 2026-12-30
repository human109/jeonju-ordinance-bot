// worker/src/why.json의 근거를 minutes/ 원문과 대조하고 검수용 WHY_REVIEW.md를 만든다. 네트워크를 쓰지 않고 minutes/는 읽기만 한다.
// 사용: node scripts/reviewWhy.mjs   오류가 있으면 목록을 보여주고 파일을 쓰지 않는다.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { meetingsFor, minutesIdOf, municipalityOf } from '../worker/src/bills.js';
import { REASON_NOT_FOUND } from '../worker/src/why.js';
import { writeAnchors } from './linkWhy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MINUTES = path.join(ROOT, 'minutes');
export const REVIEW_FILE = path.join(ROOT, 'WHY_REVIEW.md');
const MIN_LINES = 3;
const MAX_LINES = 5;
const MAX_QUOTE = 160;

const readJson = async (file) => JSON.parse(await fs.readFile(path.join(ROOT, 'worker/src', file), 'utf-8'));
const isPassedPlenary = (bill) => bill.committee === '본회의' && /가결$/.test(bill.result ?? '');
const linesOf = ({ proposal, review }) => [...proposal, ...review];

/** 의결 다음 날 공포됐다고 보고 bills.js와 같은 규칙으로 관련 회의를 찾는다. */
export function linkedMeetings(bill, bills) {
  const promDate = new Date(Date.parse(bill.date) + 86400000).toISOString().slice(0, 10).replaceAll('-', '');
  return meetingsFor({ title: bill.newName ?? bill.name, orgName: municipalityOf(bill), revision: bill.action, promDate }, bills);
}

/**
 * 안건 번호가 속한 '### 번호.' 구간. 여러 안건을 일괄 상정하면 정식본은 첫 안건의 제목만 있으므로 바로 앞 번호의 구간을 쓰고,
 * 임시회의록은 모든 안건의 제목이 잇달아 나온 뒤 본문이 한 번만 있으므로 잇단 제목들과 그 본문을 한 구간으로 본다.
 */
export function agendaSection(markdown, no) {
  const headings = [...markdown.matchAll(/^### (\d+)\. .*$/gm)].map((m) => ({ no: Number(m[1]), index: m.index, end: m.index + m[0].length }));
  const hasNoBody = (i) => i >= 0 && i + 1 < headings.length && !markdown.slice(headings[i].end, headings[i + 1].index).trim();
  let first = headings.findLastIndex((h) => h.no <= no);
  if (first < 0) return '';
  let last = first;
  while (hasNoBody(first - 1)) first -= 1;
  while (hasNoBody(last)) last += 1;
  return markdown.slice(headings[first].index, headings[last + 1]?.index);
}

/** 인용문이 구간 안에서 그 발언자의 말로 한 글자도 다르지 않게 나오는지 본다. 단락을 넘는 인용은 인정하지 않는다. */
export function isSpokenBy(section, speaker, quote) {
  let current = null;
  return section.split('\n').some((line) => {
    current = /^\*\*○(.+)\*\*$/.exec(line.trim())?.[1] ?? current;
    return current === speaker && line.includes(quote);
  });
}

/**
 * @param {(hfile: string) => string|undefined} minutesOf 회의록 원문
 * @returns {string[]} 오류 목록. 비어 있으면 모든 문장에 확인된 근거가 있다.
 */
export function checkSummaries(summaries, bills, minutesOf) {
  const errors = [];
  const seen = new Set();
  for (const summary of summaries) {
    const fail = (message) => errors.push(`${summary.date} ${summary.title}: ${message}`);
    const key = `${summary.date} ${summary.title}`;
    if (seen.has(key)) fail('요약이 두 번 있음');
    seen.add(key);
    const bill = bills.find((b) => isPassedPlenary(b) && b.date === summary.date && b.title === summary.title);
    if (!bill) { fail('본회의에서 가결된 안건이 아님'); continue; }
    const meetings = linkedMeetings(bill, bills);
    const lines = linesOf(summary);
    if (lines.length > MAX_LINES || (summary.proposal.length > 0 && lines.length < MIN_LINES)) fail(`요약이 ${lines.length}줄 (${MIN_LINES}~${MAX_LINES}줄이어야 함)`);
    for (const { text, evidence } of lines) {
      if (evidence.length === 0) fail(`근거 없음 - ${text}`);
      for (const { hfile, speaker, quote } of evidence) {
        const meeting = meetings.find(({ url }) => minutesIdOf(url) === hfile);
        if (!meeting) { fail(`관련 회의가 아님 - ${hfile}${summary.isDraft ? ' (임시회의록이 정식본으로 바뀌었으면 요약을 다시 확인)' : ''}`); continue; }
        if (meeting.isDraft && !summary.isDraft) fail(`임시회의록 근거 표시(isDraft)가 없음 - ${hfile}`);
        const { no } = bills.find((b) => b.url === meeting.url && b.title === meeting.billTitle);
        if (!quote || quote.length > MAX_QUOTE) fail(`인용은 1~${MAX_QUOTE}자 - ${quote}`);
        else if (!isSpokenBy(agendaSection(minutesOf(hfile) ?? '', no), speaker, quote)) fail(`원문에서 확인되지 않음 - ${speaker}: ${quote}`);
      }
    }
  }
  return errors;
}

/** 가결됐지만 아직 요약이 없는 안건 */
export const missingSummaries = (summaries, bills) => bills.filter((b) => isPassedPlenary(b)
  && !summaries.some((s) => s.date === b.date && s.title === b.title));

export function renderReview(summaries, bills) {
  const notFound = summaries.filter((s) => s.proposal.length === 0).length;
  const drafts = summaries.filter((s) => s.isDraft).length;
  const blocks = summaries.map((summary, i) => {
    const bill = bills.find((b) => isPassedPlenary(b) && b.date === summary.date && b.title === summary.title);
    const meetings = linkedMeetings(bill, bills);
    const render = ({ text, evidence }) => [`- ${text}`, ...evidence.map(({ hfile, speaker, quote }) => {
      const { meeting, date, url } = meetings.find((m) => minutesIdOf(m.url) === hfile);
      return `  - 근거: "${quote}" (${speaker}, [${meeting}, ${date}](${url}))`;
    })].join('\n');
    return `## ${i + 1}. ${bill.newName ?? bill.name}

- 안건: ${summary.title} (${bill.proposer})
${meetings.map((m) => `- 회의: [${m.meeting}](${m.url}), ${m.date}, ${m.result}${m.isDraft ? ', **임시회의록**' : ''}`).join('\n')}

### 제안 이유 (제안자 설명)

${summary.proposal.map(render).join('\n') || `- ${REASON_NOT_FOUND}`}

### 심사 과정

${summary.review.map(render).join('\n') || '- 회의록에서 확인된 심사 쟁점 없음'}
${summary.reviewNote ? `\n**검수 참고 (공개하지 않음):** ${summary.reviewNote}\n` : ''}`;
  });
  return `# "왜 바뀌었나" 요약 검수

> \`node scripts/reviewWhy.mjs\`가 만든 파일입니다. 직접 고치지 말고 \`worker/src/why.json\`을 고친 뒤 다시 실행하세요.

- 요약 ${summaries.length}건, 이유를 확인하지 못한 안건 ${notFound}건${drafts > 0 ? `, 임시회의록을 근거로 써서 정식본이 나오면 다시 확인할 안건 ${drafts}건` : ''}
- AI(Claude)가 회의록 원문을 읽고 썼습니다. 근거 인용문과 발언자는 원문과 글자까지 같은지 스크립트로 대조했습니다.
- 스크립트는 요약문이 인용의 뜻을 바르게 옮겼는지 확인하지 못합니다. 그 부분을 사람이 봐 주세요.
- "제안 이유"는 제안자의 주장이고, "심사 과정"은 위원의 질의와 답변, 위원회의 판단입니다.
- 출석 의원에게 배부된 검토보고서와 유인물은 회의록 본문에 없어 근거로 쓰지 않았습니다.

${blocks.join('\n')}`;
}

/** why.json, bills.json과 근거로 쓴 회의록 원문을 읽는다. */
export async function load() {
  const [summaries, bills] = await Promise.all([readJson('why.json'), readJson('bills.json')]);
  const files = (await fs.readdir(MINUTES, { recursive: true })).filter((file) => file.endsWith('.md'));
  const texts = new Map();
  for (const hfile of new Set(summaries.flatMap(linesOf).flatMap((line) => line.evidence.map((e) => e.hfile)))) {
    const file = files.find((name) => name.endsWith(`_${hfile}.md`));
    if (file) texts.set(hfile, await fs.readFile(path.join(MINUTES, file), 'utf-8'));
  }
  return { summaries, bills, minutesOf: (hfile) => texts.get(hfile) };
}

async function main() {
  const { summaries, bills, minutesOf } = await load();
  const errors = checkSummaries(summaries, bills, minutesOf);
  const missing = missingSummaries(summaries, bills).sort((a, b) => b.date.localeCompare(a.date));
  for (const bill of missing.slice(0, 20)) console.log(`요약 없음: ${bill.date} ${bill.title} (${bill.url})`);
  if (missing.length > 20) console.log(`요약 없음: 모두 ${missing.length}건 (건너뛴 안건 포함, 진행 현황은 WHY_PROGRESS.md)`);
  if (errors.length > 0) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
    return;
  }
  await fs.writeFile(REVIEW_FILE, renderReview(summaries, bills));
  console.log(`요약 ${summaries.length}건 확인, ${path.relative(ROOT, REVIEW_FILE)} 갱신`);
  await writeAnchors(); // 요약이 바뀌면 근거 링크도 다시 찾는다
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
