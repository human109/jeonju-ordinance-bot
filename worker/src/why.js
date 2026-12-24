// "왜 바뀌었나" 요약(why.json, 회의록을 읽고 미리 써서 커밋한다)을 관련 회의에 잇는다. LLM이나 외부 요청은 쓰지 않는다 (ARCHITECTURE.md 2.7).

export const REASON_NOT_FOUND = '회의록에서 이유를 확인하지 못함';

/**
 * 연결된 관련 회의의 본회의 안건(날짜와 안건명)에 맞는 요약을 준다.
 * 근거 회의가 관련 회의에 없으면 출처를 보여줄 수 없으므로 요약 전체를 내보내지 않는다.
 * 검수용 자료(quote, reviewNote)는 뺀다.
 * @param {Object[]} meetings bills.js meetingsFor() 결과. 마지막이 본회의다.
 * @param {Object[]} summaries why.json
 * @returns {{ reasonFound: boolean, proposal: Object[], review: Object[] }|null}
 */
export function whyFor(meetings, summaries) {
  const plenary = meetings.at(-1);
  const summary = plenary && summaries.find(({ date, title }) => date === plenary.date && title === plenary.billTitle);
  if (!summary) return null;
  const meetingOf = ({ hfile }) => meetings.find(({ url }) => url.includes(`hfile=${hfile}.html`));
  if ([...summary.proposal, ...summary.review].some(({ evidence }) => evidence.length === 0 || !evidence.every(meetingOf))) return null;

  const toLine = ({ text, evidence }) => {
    const sources = new Map(evidence.map((row) => {
      const { meeting, date, url } = meetingOf(row);
      return [`${row.hfile} ${row.speaker}`, { speaker: row.speaker, meeting, date, url }];
    }));
    return { text, sources: [...sources.values()] };
  };
  return { reasonFound: summary.proposal.length > 0, proposal: summary.proposal.map(toLine), review: summary.review.map(toLine) };
}
