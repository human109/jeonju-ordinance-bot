// 회의록 수집 스크립트 공통: 요청 간격, 회기 인자, 수집 현황 기록.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MINUTES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'minutes');

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** 한 번에 하나씩, 요청 시작 사이를 intervalMs 이상 띄우는 GET. 재시도도 같은 간격을 지킨다. */
export function createGet({ intervalMs = 1200, tries = 4, fetchImpl = fetch, sleep = wait, now = Date.now } = {}) {
  let queue = Promise.resolve();
  let last = -Infinity;
  const once = async (url) => {
    const rest = last + intervalMs - now();
    if (rest > 0) await sleep(rest);
    last = now();
    const res = await fetchImpl(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return res.text();
  };
  const run = async (url) => {
    for (let i = 1; ; i++) {
      try {
        return await once(url);
      } catch (error) {
        // 거부(4xx)는 다시 두드리지 않는다. 429는 잠시 뒤 다시 시도한다.
        const refused = error.status >= 400 && error.status < 500 && error.status !== 429;
        if (refused || i >= tries) throw error;
        await sleep(3000 * i);
      }
    }
  };
  return (url) => {
    const result = queue.then(() => run(url));
    queue = result.catch(() => {});
    return result;
  };
}

/** ['393-395', '401'] -> [393, 394, 395, 401] */
export function parseSessions(args) {
  return args.flatMap((arg) => {
    const [, from, to = from] = /^(\d+)(?:-(\d+))?$/.exec(arg) ?? [];
    if (!from || Number(to) < Number(from)) throw new Error(`회기 범위가 잘못됨: ${arg}`);
    return Array.from({ length: Number(to) - Number(from) + 1 }, (_, i) => Number(from) + i);
  });
}

/** 수집현황.json 내용을 사람이 읽는 수집현황.md로 바꾼다. */
export function renderStatus(status) {
  const lines = ['# 회의록 수집 현황', '', '수집 스크립트가 회기마다 다시 씁니다. 직접 고치지 마세요.', ''];
  for (const [region, { command, sessions }] of Object.entries(status)) {
    const rows = Object.entries(sessions).sort(([a], [b]) => a - b);
    const sum = (pick) => rows.reduce((total, [, row]) => total + pick(row), 0);
    lines.push(`## ${region}`, '', `목록 ${sum((r) => r.found)}건, 보관 ${sum((r) => r.saved)}건, 실패 ${sum((r) => r.failures.length)}건`, '',
      `이어서 실행(받은 것은 건너뜀): \`${command}\``, '', '| 대수 | 회기 | 목록 | 보관 | 실패 | 비고 |', '| --- | --- | --- | --- | --- | --- |');
    for (const [session, row] of rows) {
      lines.push(`| 제${row.daesu}대 | 제${session}회 | ${row.found} | ${row.saved} | ${row.failures.length} | ${row.found === 0 && row.failures.length === 0 ? '목록에 없음' : ''} |`);
    }
    const failures = rows.flatMap(([session, row]) => row.failures.map((f) => `- 제${session}회 ${f.label} (${f.id}): ${f.error}`));
    if (failures.length > 0) lines.push('', '### 실패', '', ...failures);
    lines.push('');
  }
  return lines.join('\n');
}

/** 한 회기의 결과를 수집현황.json/.md에 반영한다. */
export function recordStatus(region, command, session, result, root = MINUTES) {
  const file = path.join(root, '수집현황.json');
  const status = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : {};
  status[region] = { command, sessions: { ...status[region]?.sessions, [session]: result } };
  fs.writeFileSync(file, `${JSON.stringify(status, null, 2)}\n`);
  fs.writeFileSync(path.join(root, '수집현황.md'), renderStatus(status));
}
