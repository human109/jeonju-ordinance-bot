// "왜 바뀌었나" 요약을 나눠서 쓰기 위한 로컬 도구 (ARCHITECTURE.md 2.7). minutes/는 읽기만 하고 네트워크와 LLM을 쓰지 않는다.
//   node scripts/whyBatch.mjs next [건수=20] [출력 파일]  요약이 없는 안건을 최신순으로 골라 근거 구간을 줄 번호와 함께 뽑는다
//   node scripts/whyBatch.mjs add <초안 파일>             초안을 검사해 why.json, whySkipped.json에 더한다 (오류가 하나라도 있으면 쓰지 않는다)
//   node scripts/whyBatch.mjs progress                    WHY_PROGRESS.md를 다시 만든다
//
// 초안 형식. 인용은 "회의록id:줄번호 첫머리~끝머리"로 가리키고, 원문과 발언자는 스크립트가 그 줄에서 그대로 가져온다.
//   # 2026-06-16#1                 본회의 날짜#본회의 안건 번호 (next가 보여주는 값)
//   P 제안 이유 한 문장
//   > c:35 본 안건은~하려는 것입니다    c는 위원회(여러 번이면 c1, c2), p는 본회의. 회의록 id를 그대로 써도 된다
//   R 심사 과정 한 문장
//   > p:60 인용 전체를 그대로 적어도 된다
//   N 검수 참고 (공개하지 않음)
//   S 건너뛰는 이유 (S가 있으면 요약하지 않고 건너뛴 목록에 적는다)
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { minutesIdOf, municipalityOf } from '../worker/src/bills.js';
import { agendaSection, checkSummaries, linkedMeetings, missingSummaries } from './reviewWhy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WHY = path.join(ROOT, 'worker/src/why.json');
const SKIPPED = path.join(ROOT, 'scripts/whySkipped.json');
const PROGRESS = path.join(ROOT, 'WHY_PROGRESS.md');

const readJson = async (file, fallback) => {
  try { return JSON.parse(await fs.readFile(file, 'utf-8')); } catch (error) {
    if (error.code === 'ENOENT' && fallback) return fallback;
    throw error;
  }
};
const writeJson = (file, data) => fs.writeFile(file, `${JSON.stringify(data, null, 2)}\n`);
const keyOf = ({ date, title }) => `${date} ${title}`;
const refOf = ({ date, no }) => `${date}#${no}`;

// 인용할 일이 없는 진행 발언, 부록, 표결 명단은 뽑지 않는다. 질의·토론 종결과 의결 선포는 남긴다.
const NOISE = [
  /^---$/, /^📎/, /^\*\(.*부록에 실음\)\*$/, /^\(「.*」하는 (위원|의원)들? 있음\)$/, /^(안녕하십니까\?|감사합니다\.|수고하셨습니다\.|자리에 앉아 주시기 바랍니다\.)$/,
  /유인물로 (대체|갈음)/, /^(다음은|다음으로|이어서) (질의|토론)/, /^토론은 (먼저|반대)/, /^(더 |또 )?질의하실 위원님.{0,12}(계십니까|없으십니까|바랍니다)/,
  /^반대토론 하실 위원님.{0,5}계십니까/, /^다른 의견 (있습니까|있으십니까)\?$/, /^다른 의견이 없으므로 (가결|채택)되었음을 선포/, /에 대하여 다른 의견\S* 있\S+\?$/,
  // 완주군의회의 진행 발언
  /^\([“"].*[”"] ?하는 (위원|의원)들? 있음\)$/, /^\([“"]손드는[”"] (위원|의원) 있음\)$/, /^\*\(.*(정회|속개)\)\*$/, /^\S+ (부?위원장님|위원님|의원님|과장님)은? ?(질의|수고)/, /^(다음은 )?전문위원님(의 검토보고| 수고)/,
  /^(의석을 정돈|효율적인 회의 ?진행을|더 이상 질의하실|자세한 내용은|보다 자세한 내용은|다음은 전문위원)/, /질의가 준비(된|되신) 위원님/, /^이어서 의결을? ?하도록/, /제안설명\S* ?해 ?주시/, /^이의가 없으므로 가결되었음을 선포/,
];
const bare = (text) => text.replace(/[^\p{L}\p{N}]/gu, '');
/**
 * 산회 뒤의 출석 명단과 찬반 의원 성명은 버린다.
 * @param {string[]} [names] 완주군 본회의의 일괄 심사보고에서 남길 조례명들. 주면 그 이름이 나온 단락만 남긴다
 */
function readable(section, firstLine, names) {
  const rows = [];
  for (const [i, raw] of section.split('\n').entries()) {
    const line = raw.trim();
    if (/^\*\(.*산회\)\*$|^【이의유무/.test(line)) break;
    if (!line || NOISE.some((pattern) => pattern.test(line))) continue;
    const speaker = /^\*\*○(.+)\*\*$/.exec(line)?.[1];
    if (!speaker && names && (/의결하고자/.test(line) || !names.some((name) => bare(line).includes(name)))) continue;
    if (speaker && rows.at(-1)?.startsWith('○')) rows.pop();
    rows.push(speaker ? `○${speaker}` : `${firstLine + i} ${line}`);
  }
  return rows.join('\n');
}

const [summaries, savedSkips, bills] = await Promise.all([
  readJson(WHY), readJson(SKIPPED, []), readJson(path.join(ROOT, 'worker/src/bills.json')),
]);
// 임시회의록만 보고 건너뛴 안건은 정식본으로 바뀌면 다시 쓸 대상이 된다.
const skipped = savedSkips.filter((s) => !s.isDraft || bills.some((b) => b.isDraft && keyOf(b) === keyOf(s)));
const files = (await fs.readdir(path.join(ROOT, 'minutes'), { recursive: true })).filter((file) => file.endsWith('.md'));
const texts = new Map();
async function minutesOf(hfile) {
  if (!texts.has(hfile)) {
    const file = files.find((name) => name.endsWith(`_${hfile}.md`));
    texts.set(hfile, file ? await fs.readFile(path.join(ROOT, 'minutes', file), 'utf-8') : '');
  }
  return texts.get(hfile);
}

/** 관련 회의마다 그 안건의 구간과, 구간 첫 줄의 줄 번호를 준다. */
async function sectionsOf(bill) {
  return Promise.all(linkedMeetings(bill, bills).map(async ({ url, billTitle, meeting, result, isDraft }) => {
    const hfile = minutesIdOf(url);
    const { no } = bills.find((b) => b.url === url && b.title === billTitle);
    const markdown = await minutesOf(hfile);
    const section = agendaSection(markdown, no);
    return { hfile, no, meeting, result, isDraft, section, firstLine: markdown.slice(0, markdown.indexOf(section)).split('\n').length };
  }));
}

function pending() {
  const skip = new Set(skipped.map(keyOf));
  return missingSummaries(summaries, bills).filter((bill) => !skip.has(keyOf(bill)))
    .sort((a, b) => b.date.localeCompare(a.date) || a.no - b.no);
}

async function next(count = '20', output) {
  const targets = pending().slice(0, Number(count));
  const heads = [];
  const sections = new Map();
  for (const bill of targets) {
    const found = await sectionsOf(bill);
    heads.push(`# ${refOf(bill)} ${bill.title} [${bill.proposer}]\n   ${found.map((s) => `${s.hfile}#${s.no}(${s.result})`).join(' ') || '관련 회의 연결 안 됨'}`);
    for (const s of found) {
      const id = `${s.hfile}:${s.firstLine}`;
      if (!sections.has(id)) sections.set(id, s);
    }
  }
  const names = targets.filter((bill) => municipalityOf(bill) === '완주군').map(({ name }) => bare(name));
  const bodies = [...sections.values()].map(({ hfile, meeting, section, firstLine }) => `\n===== ${hfile} ${meeting}\n${
    readable(section, firstLine, /완주군의회 본회의/.test(meeting) ? names : undefined)}`);
  const text = `${heads.join('\n')}\n${bodies.join('\n')}\n`;
  if (output) await fs.writeFile(output, text); else process.stdout.write(text);
  console.error(`${targets.length}건, ${text.length}자 (남은 안건 ${pending().length}건)`);
}

/** 가리킨 줄에서 인용과 발언자를 그대로 가져온다. */
async function quoteAt(ref, sections) {
  const [, id, lineNo, pointer] = /^(\w+):(\d+) (.+)$/.exec(ref) ?? [];
  const hfile = id === 'p' ? sections.at(-1)?.hfile : /^c\d?$/.test(id) ? sections.slice(0, -1)[(id[1] ?? 1) - 1]?.hfile : id;
  if (!hfile) throw new Error(`근거 형식 오류 - ${ref}`);
  const lines = (await minutesOf(hfile)).split('\n');
  const line = lines[lineNo - 1] ?? '';
  const [head, tail] = pointer.split('~');
  const start = line.indexOf(head);
  const end = tail === undefined ? start + head.length : line.indexOf(tail, start + head.length) + tail.length;
  if (start < 0 || (tail !== undefined && end < start + head.length + tail.length)) throw new Error(`원문에 없음 - ${ref}`);
  const speaker = lines.slice(0, lineNo).reverse().map((l) => /^\*\*○(.+)\*\*$/.exec(l.trim())?.[1]).find(Boolean);
  if (!speaker) throw new Error(`발언자 없음 - ${ref}`);
  return { hfile, speaker, quote: line.slice(start, end) };
}

async function add(file) {
  const errors = [];
  const added = [];
  const newlySkipped = [];
  const known = new Map(pending().map((bill) => [refOf(bill), bill]));
  for (const block of (await fs.readFile(file, 'utf-8')).split(/^# /m).slice(1)) {
    const [head, ...rows] = block.trim().split('\n');
    const bill = known.get(head.trim().split(' ')[0]);
    if (!bill) { errors.push(`대상 안건이 아님 - ${head}`); continue; }
    const sections = await sectionsOf(bill);
    const base = { date: bill.date, title: bill.title, ...(bill.isDraft || sections.some((s) => s.isDraft) ? { isDraft: true } : {}) };
    const summary = { ...base, proposal: [], review: [] };
    let reason;
    let current;
    for (const row of rows.map((r) => r.trim()).filter(Boolean)) {
      const [mark, body] = [row[0], row.slice(2).trim()];
      if (mark === 'P' || mark === 'R') summary[mark === 'P' ? 'proposal' : 'review'].push(current = { text: body, evidence: [] });
      else if (mark === '>' && current) await quoteAt(body, sections).then((e) => current.evidence.push(e), (e) => errors.push(`${head}: ${e.message}`));
      else if (mark === 'N') summary.reviewNote = body;
      else if (mark === 'S') reason = body;
      else errors.push(`${head}: 알 수 없는 줄 - ${row}`);
    }
    if (reason) newlySkipped.push({ ...base, reason });
    else if (summary.proposal.length === 0 && !(summary.review.length && summary.reviewNote)) errors.push(`${head}: 제안 이유 없음 (비워 두려면 N에, 건너뛰려면 S에 이유를 적는다)`);
    else added.push(summary);
  }
  errors.push(...checkSummaries(added, bills, (hfile) => texts.get(hfile)));
  if (errors.length > 0) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
    return;
  }
  summaries.push(...added);
  skipped.push(...newlySkipped);
  await writeJson(WHY, summaries);
  await writeJson(SKIPPED, skipped);
  await progress();
  console.log(`요약 ${added.length}건, 건너뜀 ${newlySkipped.length}건 추가`);
}

async function progress() {
  const left = pending();
  const billOf = ({ date, title }) => bills.find((b) => b.committee === '본회의' && b.date === date && b.title === title);
  const sessionOf = (item) => billOf(item).session;
  const COUNCILS = ['전주시', '완주군'];
  const rows = new Map(COUNCILS.map((council) => [council, new Map()]));
  const count = (items, column) => items.forEach((item) => {
    const bill = billOf(item);
    const sessions = rows.get(municipalityOf(bill));
    if (!sessions.has(bill.session)) sessions.set(bill.session, [0, 0, 0]);
    sessions.get(bill.session)[column] += 1;
  });
  count(summaries, 0); count(skipped, 1); count(left, 2);
  const totals = COUNCILS.map((council) => {
    const [done, skip, rest] = [...rows.get(council).values()].reduce((sum, cells) => sum.map((n, i) => n + cells[i]), [0, 0, 0]);
    return `- ${council}의회: 가결 조례 안건 ${done + skip + rest}건 중 완료 ${done}건, 건너뜀 ${skip}건, 남음 ${rest}건`;
  });
  const table = COUNCILS.map((council) => `### ${council}의회

| 회기 | 완료 | 건너뜀 | 남음 |
|---|---:|---:|---:|
${[...rows.get(council)].sort(([a], [b]) => b - a).map(([session, cells]) => `| 제${session}회 | ${cells.join(' | ')} |`).join('\n')}`);
  const drafts = [['완료', summaries], ['건너뜀', skipped]].flatMap(([state, items]) => items.filter((s) => s.isDraft).map((s) => `- [${state}] ${keyOf(s)} (제${sessionOf(s)}회)`));
  await fs.writeFile(PROGRESS, `# "왜 바뀌었나" 요약 진행 현황

> \`node scripts/whyBatch.mjs\`가 만든 파일입니다. 직접 고치지 마세요.

- 완료 ${summaries.length}건, 건너뜀 ${skipped.length}건, 남음 ${left.length}건 (본회의에서 가결·수정가결된 조례 안건 기준)
${totals.join('\n')}
- 최신 회기부터 거꾸로 진행합니다.${left.length ? ` 다음 안건: ${keyOf(left[0])} (제${left[0].session}회)` : ''}

## 이어서 하는 방법

1. \`node scripts/whyBatch.mjs next 20 /tmp/why-next.txt\` - 다음 20건의 회의록 구간을 뽑습니다.
2. 구간을 읽고 초안을 씁니다. 형식은 \`scripts/whyBatch.mjs\` 맨 위, 작성 규칙은 ARCHITECTURE.md 2.7에 있습니다.
3. \`node scripts/whyBatch.mjs add <초안 파일>\` - 인용을 대조하고 \`why.json\`과 이 파일을 갱신합니다.
4. \`node scripts/reviewWhy.mjs && npm test\` 후 커밋합니다.

## 회기별 현황

${table.join('\n\n')}

## 건너뛴 안건

${skipped.map((s) => `- ${keyOf(s)} (제${sessionOf(s)}회): ${s.reason}`).join('\n') || '- 없음'}

## 임시회의록 근거 (정식본이 나오면 다시 확인)

정식본을 받고 \`node scripts/extractBills.mjs\`를 실행하면 \`reviewWhy.mjs\`와 \`npm test\`가 아래 "완료" 안건을 오류로 알립니다.
그 안건은 \`why.json\`에서 지우고 정식본과 위원회 회의록으로 다시 씁니다. "건너뜀" 안건은 저절로 "남음"으로 돌아옵니다.

${drafts.join('\n') || '- 없음'}
`);
}

const [command, ...args] = process.argv.slice(2);
const commands = { next, add, progress };
if (commands[command]) await commands[command](...args);
else { console.error('사용: node scripts/whyBatch.mjs next [건수] [출력 파일] | add <초안 파일> | progress'); process.exitCode = 1; }
