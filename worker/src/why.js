// "왜 만들어졌나·바뀌었나" 요약(why.json, 회의록을 읽고 미리 써서 커밋한다)을 관련 회의에 잇는다. LLM이나 외부 요청은 쓰지 않는다 (ARCHITECTURE.md 2.7).

import { minutesIdOf } from './bills.js';

/** 여러 구분을 함께 가리킬 때(필터, 안내)의 이름 */
export const WHY_NAME = '“왜 만들어졌나·바뀌었나”';

/**
 * 이유 요약의 이름. 제정은 새로 만든 것이고 폐지는 없앤 것이라 "바뀌었나"가 맞지 않는다.
 * 전부개정은 있던 조례를 통째로 고친 것이라 일부개정과 같이 부른다.
 * @param {string} revision 법제처의 제개정구분 또는 bills.json의 action
 */
export const whyLabel = (revision) => (/제정$/.test(revision) ? '왜 만들어졌나' : /폐지$/.test(revision) ? '왜 폐지됐나' : '왜 바뀌었나');

export const REASON_NOT_FOUND = '회의록에서 이유를 확인하지 못함';

const NO_ANCHORS = { agenda: {}, quotes: {} };
const pathTo = (anchor) => (anchor ? `/minutes/${anchor}` : null);

/** 요약 한 건을 가리키는 값. minutesAnchors.json의 quotes가 이 값으로 나뉜다. */
export const whyKey = ({ date, title }) => `${date} ${title}`;

/** 요약의 근거 인용 전부. 순서가 minutesAnchors.json의 주소 순서와 같다. */
export const evidenceOf = ({ proposal, review }) => [...proposal, ...review].flatMap(({ evidence }) => evidence);

const summaryOf = (plenary, summaries) => summaries.find(({ date, title }) => date === plenary.date && title === plenary.billTitle);

/**
 * 관련 회의마다 이 사이트의 안건 논의 주소(path)를 붙인다. 모르면 붙이지 않고, 화면은 원문 주소를 쓴다.
 * @param {Object[]} meetings bills.js meetingsFor() 결과
 * @param {Object} anchors minutesAnchors.json
 */
export const withPaths = (meetings, anchors) => meetings.map((meeting) => {
  const path = pathTo(anchors.agenda[minutesIdOf(meeting.url)]?.[meeting.billTitle]);
  return path ? { ...meeting, path } : meeting;
});

/** 요약이 근거로 삼은 그 회의의 인용문들. 회의록 화면에서 강조할 때만 쓴다. */
export function quotesIn(meetings, summaries, meetingId) {
  const summary = meetings.length > 0 && summaryOf(meetings.at(-1), summaries);
  return summary ? evidenceOf(summary).filter(({ hfile }) => hfile === meetingId).map(({ quote }) => quote) : [];
}

/**
 * 연결된 관련 회의의 본회의 안건(날짜와 안건명)에 맞는 요약을 준다.
 * 근거 회의가 관련 회의에 없으면 출처를 보여줄 수 없으므로 요약 전체를 내보내지 않는다.
 * 검수용 자료(quote, reviewNote)는 뺀다.
 * @param {Object[]} meetings bills.js meetingsFor() 결과. 마지막이 본회의다.
 * @param {Object[]} summaries why.json
 * @param {Object} [anchors] minutesAnchors.json. 출처의 paths는 근거 발언마다의 이 사이트 주소이고, 모르면 빈 목록이다
 * @returns {{ reasonFound: boolean, isDraft?: true, proposal: Object[], review: Object[] }|null} isDraft는 임시회의록을 근거로 쓴 요약
 */
export function whyFor(meetings, summaries, anchors = NO_ANCHORS) {
  const plenary = meetings.at(-1);
  const summary = plenary && summaryOf(plenary, summaries);
  if (!summary) return null;
  const meetingOf = ({ hfile }) => meetings.find(({ url }) => minutesIdOf(url) === hfile);
  if ([...summary.proposal, ...summary.review].some(({ evidence }) => evidence.length === 0 || !evidence.every(meetingOf))) return null;

  const paths = new Map(evidenceOf(summary).map((row, i) => [row, pathTo(anchors.quotes[whyKey(summary)]?.[i])]));
  const toLine = ({ text, evidence }) => {
    const sources = new Map();
    for (const row of evidence) {
      const { meeting, date, url } = meetingOf(row);
      const key = `${row.hfile} ${row.speaker}`;
      if (!sources.has(key)) sources.set(key, { speaker: row.speaker, meeting, date, url, paths: [] });
      const known = sources.get(key).paths;
      const path = paths.get(row);
      if (path && !known.includes(path)) known.push(path);
    }
    return { text, sources: [...sources.values()] };
  };
  return {
    reasonFound: summary.proposal.length > 0, ...(summary.isDraft ? { isDraft: true } : {}),
    proposal: summary.proposal.map(toLine), review: summary.review.map(toLine),
  };
}
