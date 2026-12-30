// 전주시의회 임시회의록. 의회 사이트에는 확정본만 올라오므로, 아직 없는 최근 회의는 CLIK에 [임시]로 공개된 것을 받는다.
// scrapeMinutes.mjs가 정식본을 받은 뒤에 부른다. 정식본은 어떤 경우에도 고치거나 지우지 않는다 (ARCHITECTURE.md 2.12).
import fs from 'node:fs';
import path from 'node:path';
import { MINUTES, collectMeetings, safe } from './minutesCommon.mjs';
import { JEONJU, fetchMeetings, viewerUrl } from './scrapeWanjuMinutes.mjs';

const DRAFT_DAYS = 180; // 이보다 오래된 회의는 정식본이 있다고 보고 CLIK 목록을 더 넘기지 않는다

/** CLIK에 [임시]로 공개된 최근 전주시 회의. */
export async function fetchDrafts({ get, now = Date.now() }) {
  const since = new Date(now - DRAFT_DAYS * 86400000).toISOString().slice(0, 10);
  return (await fetchMeetings({ since, get, council: JEONJU })).filter((m) => m.provisional);
}

/** 폴더의 회의록. key는 파일명에서 문서번호를 뺀 '위원회_차수_날짜_'이고, 정식본과 임시본이 같은 회의인지 이것으로 본다. */
function readDir(dir) {
  const names = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((name) => name.endsWith('.md'));
  return names.map((name) => ({
    name, key: name.replace(/[^_]+$/, ''),
    isDraft: /^status: 임시회의록$/m.test(fs.readFileSync(path.join(dir, name), 'utf-8').split('\n---\n')[0]),
  }));
}

/** 정식본이 저장된 회의의 임시본을 지운다. 회의명·차수·날짜가 모두 같고 임시 표시가 있는 파일만 지운다. */
function replaceDrafts(dir) {
  const files = readDir(dir);
  const official = new Set(files.filter((f) => !f.isDraft).map((f) => f.key));
  for (const { name } of files.filter((f) => f.isDraft && official.has(f.key))) {
    fs.unlinkSync(path.join(dir, name));
    console.error(`  - 정식본으로 교체: ${name}`);
  }
  return official;
}

/** 임시본을 정식본으로 교체하고, 정식본이 없는 회의의 임시본을 받아 정식본 수집 결과(result)에 더한다. */
export async function collectDrafts({ session, daesu, result, drafts, get, render, root = MINUTES }) {
  const dir = path.join(root, `제${daesu}대`, `제${session}회`);
  const official = replaceDrafts(dir);
  const keyOf = (m) => `${[safe(m.committee), m.cha, m.date].filter(Boolean).join('_')}_`;
  const wanted = drafts.filter((m) => m.session === session && m.daesu === daesu && !official.has(keyOf(m)));
  const { failures } = wanted.length === 0 ? { failures: [] }
    : await collectMeetings({ dir, meetings: wanted, get, urlOf: viewerUrl, render });
  replaceDrafts(dir); // 본문을 읽고서야 개회식으로 밝혀진 임시본이 정식본과 겹칠 수 있다
  // CLIK 목록에서 사라졌어도 정식본이 없으면 보관 중인 임시본은 그대로 두고 센다.
  const kept = readDir(dir).filter((f) => f.isDraft).length;
  return {
    ...result, found: result.found + kept + failures.length, saved: result.saved + kept,
    ...(kept > 0 ? { drafts: kept } : {}), failures: [...result.failures, ...failures],
  };
}
