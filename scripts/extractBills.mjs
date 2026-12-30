// minutes/ 회의록에서 조례 안건의 메타 정보만 뽑아 worker/src/bills.json을 만든다. 네트워크를 쓰지 않고 minutes/는 읽기만 한다.
// 사용: node scripts/extractBills.mjs                       bills.json 생성 + 추출 요약
//       node scripts/extractBills.mjs --verify <목록.json>  저장해 둔 /api/recent?region=전주 응답으로 연결률 확인
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { meetingsFor, meetingsOfBill, municipalityOf, nameKey, parseBillTitle } from '../worker/src/bills.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MINUTES = path.join(ROOT, 'minutes');
const OUTPUT = path.join(ROOT, 'worker/src/bills.json');

/** 줄에 나온 의사일정 번호 (중복 제거) */
const agendaNumbers = (line) => [...new Set([...line.matchAll(/의사일정 제(\d+)항/g)].map((m) => Number(m[1])))];

function toResult(line) {
  if (/제안하기로 의결/.test(line)) return '위원회안 제안';
  if (/부결/.test(line)) return '부결';
  if (/수정\s*가결/.test(line)) return '수정가결';
  return /원안/.test(line) ? '원안가결' : '가결';
}

const bareTitle = (text) => text.replace(/[^\p{L}\p{N}]/gu, '');

/** 완주군의회 산업건설위원회처럼 번호 없이 안건명만 부르는 의결 문장의 안건 번호. 긴 안건명에 든 짧은 안건명은 뺀다. */
function namedNumbers(line, items) {
  if (!/의결하고자|(가결|부결|채택|보류)\s*(되었|됐)음을 선포/.test(line)) return [];
  const text = bareTitle(line);
  const named = items.map(({ no, title }) => ({ no, name: bareTitle(title) })).filter(({ name }) => name && text.includes(name));
  return named.filter(({ name }) => !named.some((other) => other.name !== name && other.name.includes(name))).map(({ no }) => no);
}

/**
 * 의결 선포를 안건 번호에 잇는다. 선포 문장에 번호가 없으면 의장이 바로 앞에서 의견을 물은 안건으로 본다.
 * @param {string} body
 * @param {{ no: number, title: string }[]} [items] 번호 대신 안건명으로도 찾을 안건들 (완주군만. 전주는 늘 번호를 부른다)
 */
export function readDecisions(body, items = []) {
  const results = new Map();
  const newNames = new Map();
  let asked = null;
  for (const line of body.split('\n')) {
    const spoken = agendaNumbers(line);
    const numbers = spoken.length > 0 ? spoken : namedNumbers(line, items);
    const only = numbers.length === 1 ? numbers[0] : null;
    if (/(가결|부결|채택|보류|제안하기로 의결)\s*(되었|됐)음을 선포/.test(line)) {
      const no = only ?? asked;
      // 수정안만 부결된 경우에는 원안 표결이 이어지므로 아직 결과가 아니다.
      if (no !== null && /([가부]결|제안하기로 의결)\s*(되었|됐)음을 선포/.test(line) && !/수정안/.test(line)) results.set(no, toResult(line));
      asked = null;
    } else if (numbers.length > 0 && /대하여|의결하고자/.test(line)) {
      asked = only;
    }
    const renamed = /조례명을 ['"「]?((?:전주시|완주)[^'"「」]*?조례)['"」]?로 변경/.exec(line);
    if (renamed && only !== null) newNames.set(only, renamed[1]);
  }
  return { results, newNames };
}

/** 회의록 한 건의 번호 붙은 안건을 모두 뽑는다 (조례가 아닌 안건 포함). */
export function extractAgenda(markdown) {
  const meta = Object.fromEntries([...markdown.split('\n---\n')[0].matchAll(/^(\w+): (.*)$/gm)].map((m) => [m[1], m[2].trim()]));
  const section = /^## (?:부의된|심사된) 안건\n([^]*?)\n---\n([^]*)/m.exec(markdown);
  if (!section) return [];
  const items = [...section[1].matchAll(/^- (\d+)\. *(.+)$/gm)].map(([, number, text]) => {
    const [, title, notes] = /^(.*?)((?:\([^()]*(?:제출|발의|위원회안)\))*)$/.exec(text.trim());
    return { no: Number(number), title, notes };
  });
  const { results, newNames } = readDecisions(section[2], meta.region === '완주군' ? items : []);
  return items.map(({ no, title, notes }) => {
    return {
      session: Number(meta.session), committee: meta.committee,
      meeting: `제${meta.session}회 ${meta.region ?? '전주시'}의회 ${meta.committee} ${meta.cha}`, date: meta.date, url: meta.sourceUrl,
      no, title, proposer: /^\(([^()]*)\)/.exec(notes)?.[1] ?? '', result: results.get(no) ?? null,
      ...(newNames.has(no) ? { newName: newNames.get(no) } : {}),
      ...(meta.status ? { isDraft: true } : {}), // 임시회의록. 정식본이 나오면 내용과 주소가 바뀔 수 있다
    };
  });
}

/** 전주시 회의록인지 (minutes/제N대/...). 완주군 등 다른 지역 폴더와 수집현황.md는 전주 안건으로 섞지 않는다. */
export const isJeonjuMinutes = (file) => /^제\d+대[\\/].*\.md$/.test(file);

/** 조례 안건을 뽑는 회의록: 전주(제N대/)와 완주(완주군/제N대/). 전북은 아직 뽑지 않는다. */
export const hasBills = (file) => isJeonjuMinutes(file.replace(/^완주군[\\/]/, ''));

/** minutes/의 전주시·완주군 회의록 전체. bills는 조례 안건만, 날짜·회의·번호순. */
export async function extractAll() {
  const files = (await fs.readdir(MINUTES, { recursive: true })).filter(hasBills).sort();
  const agenda = (await Promise.all(files.map((file) => fs.readFile(path.join(MINUTES, file), 'utf-8')))).flatMap(extractAgenda);
  const bills = agenda.flatMap((row) => {
    const parsed = parseBillTitle(row.title);
    return parsed ? [{ ...row, ...parsed }] : [];
  }).sort((a, b) => a.date.localeCompare(b.date) || a.url.localeCompare(b.url) || a.no - b.no);
  // 조례라는 말이 있는데 해석하지 못한 안건은 사람이 볼 수 있게 따로 준다.
  const skipped = agenda.filter((row) => /조례/.test(row.title) && !parseBillTitle(row.title));
  return { files: files.length, agenda, bills, skipped };
}

function verify(items, bills) {
  const plenary = bills.filter((b) => b.committee === '본회의' && /가결$/.test(b.result ?? ''));
  const linked = new Set();
  for (const item of items) {
    const last = meetingsFor(item, bills).at(-1);
    if (!last) continue;
    linked.add(`${last.date} ${last.billTitle}`);
    console.log(`연결  ${item.title} (공포 ${item.promDate}) <- ${last.date} ${last.billTitle}`);
  }
  for (const b of plenary.filter((row) => !linked.has(`${row.date} ${row.title}`))) {
    const same = items.filter((item) => nameKey(item.title) === nameKey(b.newName ?? b.name));
    console.log(`미연결  ${b.date} ${b.title}: ${same.length > 0
      ? `같은 이름의 기록 ${same.map((i) => `${i.promDate}/${i.revision || '구분 없음'}/${i.orgName}`).join(', ')}` : '목록에 같은 이름이 없음'}`);
  }
  console.log(`가결 조례 ${plenary.length}건 중 ${linked.size}건 연결 (${(linked.size / plenary.length * 100).toFixed(1)}%)`);
}

async function main() {
  const { files, agenda, bills, skipped } = await extractAll();
  const [flag, file] = process.argv.slice(2);
  if (flag === '--verify') {
    verify(JSON.parse(await fs.readFile(file, 'utf-8')).items, bills);
    return;
  }
  await fs.writeFile(OUTPUT, `${JSON.stringify(bills, null, 2)}\n`);
  const count = (rows, plenary) => rows.filter((b) => (b.committee === '본회의') === plenary).length;
  console.log(`회의록 ${files}건, 안건 ${agenda.length}건 -> 조례 안건 ${bills.length}건 (본회의 ${count(bills, true)}, 위원회 ${count(bills, false)})`);
  for (const b of bills) console.log(`  ${b.date} ${b.committee} ${b.no}. ${b.title}${b.newName ? ` => ${b.newName}` : ''} [${b.proposer}] ${b.result ?? '결과 불명'}`);
  for (const row of skipped) console.log(`  해석 못함: ${row.date} ${row.committee} ${row.no}. ${row.title}`);
  for (const council of ['전주시', '완주군']) summarize(council, bills.filter((b) => municipalityOf(b) === council));
}

/** 지자체 한 곳의 의결 결과와 위원회 심사 연결 건수. 결과를 모르거나 심사가 연결되지 않은 안건은 따로 보여준다. */
function summarize(council, bills) {
  const plenary = bills.filter((b) => b.committee === '본회의');
  const passed = plenary.filter((b) => /가결$/.test(b.result ?? ''));
  const linked = passed.map((b) => meetingsOfBill(b, bills).length);
  console.log(`\n${council}: 본회의 조례 안건 ${plenary.length}건 중 가결 ${passed.length}건, 부결 ${plenary.filter((b) => b.result === '부결').length}건, 결과 불명 ${plenary.filter((b) => !b.result).length}건`);
  console.log(`  가결 안건 중 위원회 심사까지 연결 ${linked.filter((n) => n > 1).length}건, 본회의만 ${linked.filter((n) => n === 1).length}건, 연결 안 됨 ${linked.filter((n) => n === 0).length}건`);
  for (const b of bills.filter((row) => !row.result)) console.log(`  [결과 불명] ${b.date} ${b.committee} ${b.no}. ${b.title} ${b.url}`);
  for (const [i, b] of passed.entries()) if (linked[i] < 2) console.log(`  [${linked[i] ? '심사 없음' : '연결 안 됨'}] ${b.date} ${b.no}. ${b.title}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
