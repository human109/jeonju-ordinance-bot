import { escapeHtml } from './format.js';

// /, /recent, /search가 함께 쓰는 색, 글꼴, 여백.
export const BASE_CSS = `  :root {
    --bg: #f7f8fa; --card: #ffffff; --text: #1c2330; --muted: #5d6778;
    --line: #dde2ea; --accent: #2563eb; --accent-bg: #e8f0fe;
    --new: #15803d; --new-bg: #e6f6ec; --amend: #b45309; --amend-bg: #fdf1dc;
    --del: #a61b12; --del-bg: #fdecea; --code-bg: #eef1f6;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #12161d; --card: #1a202b; --text: #e6e9ef; --muted: #98a2b3;
      --line: #2c3544; --accent: #7aa7ff; --accent-bg: #1d2a45;
      --new: #5bd08a; --new-bg: #14301f; --amend: #f0b45a; --amend-bg: #3a2a10;
      --del: #ffa198; --del-bg: #3d1c1a; --code-bg: #232b38;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--text);
    font: 16px/1.7 -apple-system, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif;
  }
  main { max-width: 760px; margin: 0 auto; padding: 32px 16px 64px; }
  h1 { font-size: 1.7rem; margin: 0 0 8px; }
  h2 { font-size: 1.2rem; margin: 40px 0 12px; }
  p { margin: 8px 0; }
  .lead { color: var(--muted); }
  a { color: var(--accent); }
  .tag { display: inline-block; padding: 1px 9px; border-radius: 99px; font-size: .85rem; font-weight: 600; }
  .tag.new { background: var(--new-bg); color: var(--new); }
  .tag.amend { background: var(--amend-bg); color: var(--amend); }
  footer { margin-top: 40px; color: var(--muted); font-size: .88rem; }
  .search { display: flex; gap: 8px; margin: 16px 0; }
  .search input {
    flex: 1; min-width: 0; padding: 10px 14px; border: 1px solid var(--line); border-radius: 8px;
    background: var(--card); color: var(--text); font: inherit;
  }
  .search button { padding: 10px 20px; border: 0; border-radius: 8px; background: var(--accent-bg); color: var(--accent); font: inherit; font-weight: 600; cursor: pointer; }
`;

/** /search로 보내는 검색창. 글자 수 제한은 search.js와 같아야 한다. region이 있으면 그 지역을 유지한다. */
export const renderSearchForm = ({ q = '', region = '' } = {}) => `<form class="search" action="/search" method="get" role="search">
    <input type="search" name="q" aria-label="조례명 검색" placeholder="조례명 검색 (예: 주차장, 유기견)" required minlength="2" maxlength="50" value="${escapeHtml(q)}">${
  region ? `<input type="hidden" name="region" value="${escapeHtml(region)}">` : ''}
    <button type="submit">검색</button>
  </form>`;

// Static explainer page served at GET / — how an ordinance change becomes a Telegram alert.
export const GUIDE_HTML = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>조례 알림 동작 원리</title>
<style>
${BASE_CSS}
  .card {
    background: var(--card); border: 1px solid var(--line); border-radius: 12px;
    padding: 16px 18px; margin: 12px 0;
  }
  ol.steps { list-style: none; padding: 0; margin: 0; counter-reset: s; }
  ol.steps li {
    counter-increment: s; position: relative;
    background: var(--card); border: 1px solid var(--line); border-radius: 12px;
    padding: 14px 16px 14px 56px; margin: 10px 0;
  }
  ol.steps li::before {
    content: counter(s); position: absolute; left: 16px; top: 14px;
    width: 28px; height: 28px; border-radius: 50%;
    background: var(--accent-bg); color: var(--accent);
    display: grid; place-items: center; font-weight: 700; font-size: .9rem;
  }
  ol.steps b { display: block; }
  ol.steps span { color: var(--muted); font-size: .94rem; }
  code {
    background: var(--code-bg); padding: 1px 6px; border-radius: 5px;
    font: .88em ui-monospace, Consolas, monospace;
  }
  table { width: 100%; border-collapse: collapse; font-size: .94rem; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; }
  .msg {
    background: var(--card); border: 1px solid var(--line); border-left: 4px solid var(--accent);
    border-radius: 8px; padding: 14px 16px; font-size: .94rem; white-space: pre-wrap;
  }
  .msg del { color: var(--muted); }
  .msg ins { text-decoration: none; font-weight: 700; }
  svg { width: 100%; height: auto; display: block; }
  svg text { fill: var(--text); font: 600 13px -apple-system, "Segoe UI", "Malgun Gothic", sans-serif; }
  svg .sub { fill: var(--muted); font-weight: 400; font-size: 11px; }
  svg .box { fill: var(--card); stroke: var(--line); stroke-width: 1.5; }
  svg .hot { fill: var(--accent-bg); stroke: var(--accent); stroke-width: 1.5; }
  svg .arrow { stroke: var(--muted); stroke-width: 1.5; fill: none; }
  svg .head { fill: var(--muted); }
</style>
</head>
<body>
<main>
  <h1>조례 알림은 어떻게 텔레그램으로 오나요?</h1>
  <p class="lead">조례가 새로 만들어지거나 고쳐지면, 사람이 확인하지 않아도 매시간 자동으로 감지해서 어떤 조문이 바뀌었는지까지 텔레그램으로 보내줍니다.</p>
  <p><a href="/recent">최근 변경된 조례 보기 →</a> · <a href="/search">조례 검색 →</a></p>

  <h2>한눈에 보기</h2>
  <div class="card">
    <svg viewBox="0 0 700 250" role="img" aria-label="크론 트리거가 법제처 API를 조회하고, 변경을 감지해 텔레그램으로 보내는 흐름">
      <defs>
        <marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0 0 L10 5 L0 10 z" class="head"/>
        </marker>
      </defs>
      <rect class="box" x="10" y="20" width="150" height="62" rx="10"/>
      <text x="85" y="46" text-anchor="middle">크론 트리거</text>
      <text class="sub" x="85" y="65" text-anchor="middle">매시 정각 실행</text>

      <rect class="box" x="275" y="20" width="150" height="62" rx="10"/>
      <text x="350" y="46" text-anchor="middle">법제처 API</text>
      <text class="sub" x="350" y="65" text-anchor="middle">조례 목록·본문 조회</text>

      <rect class="hot" x="540" y="20" width="150" height="62" rx="10"/>
      <text x="615" y="46" text-anchor="middle">Worker (monitor)</text>
      <text class="sub" x="615" y="65" text-anchor="middle">변경 판단 + 조문 비교</text>

      <rect class="box" x="540" y="165" width="150" height="62" rx="10"/>
      <text x="615" y="191" text-anchor="middle">SQLite 상태</text>
      <text class="sub" x="615" y="210" text-anchor="middle">지난번 공포일자·조문</text>

      <rect class="box" x="275" y="165" width="150" height="62" rx="10"/>
      <text x="350" y="191" text-anchor="middle">텔레그램 봇</text>
      <text class="sub" x="350" y="210" text-anchor="middle">sendMessage</text>

      <rect class="box" x="10" y="165" width="150" height="62" rx="10"/>
      <text x="85" y="191" text-anchor="middle">수신자</text>
      <text class="sub" x="85" y="210" text-anchor="middle">기본 수신자 + 구독자</text>

      <path class="arrow" d="M160 51 H272" marker-end="url(#ah)"/>
      <path class="arrow" d="M425 51 H537" marker-end="url(#ah)"/>
      <path class="arrow" d="M615 82 V162" marker-end="url(#ah)"/>
      <path class="arrow" d="M540 196 H428" marker-end="url(#ah)"/>
      <path class="arrow" d="M275 196 H163" marker-end="url(#ah)"/>
    </svg>
  </div>

  <h2>단계별 동작</h2>
  <ol class="steps">
    <li><b>매시 정각에 깨어납니다</b>
      <span>Cloudflare 크론 트리거(<code>0 * * * *</code>)가 Worker의 <code>monitor()</code>를 실행합니다.</span></li>
    <li><b>감시 목록의 조례를 조회합니다</b>
      <span>전북특별자치도·전주시·경상남도·창원시·완주군별로 법제처 Open API에서 최신 조례 목록을 가져옵니다. 전북·경남은 도 자체 조례만 다루고, 관할 시군 조례는 제외합니다. 최신 목록은 매번 확인하고, 오래된 목록은 여러 번에 나눠 차례로 확인합니다.</span></li>
    <li><b>이전 기록과 비교합니다</b>
      <span>조례마다 <code>공포일자-공포번호</code> 값을 만들어 저장된 값과 비교합니다.
        기록이 아예 없으면 <span class="tag new">🆕 신규 제정</span>,
        기록은 있는데 값이 다르면 <span class="tag amend">✏️ 개정</span>으로 판단합니다. 같으면 아무것도 하지 않습니다.</span></li>
    <li><b>바뀐 조문을 찾아냅니다</b>
      <span>변경된 조례만 본문을 다시 받아 지난번에 저장해 둔 조문 스냅샷과 단어 단위로 비교합니다.
        조문별로 신설·개정·삭제를 구분하고, 개정은 추가/삭제된 단어를 표시합니다.</span></li>
    <li><b>받을 사람을 정합니다</b>
      <span>조례가 속한 지역을 <code>/subscribe</code>로 구독한 사람에게 보냅니다. 전북·전주는 기본 수신자에게도 보내고, 경남·창원·완주는 직접 구독한 사람에게만 보냅니다. 여러 지역에 걸려도 한 번만 보냅니다.</span></li>
    <li><b>텔레그램으로 보냅니다</b>
      <span>수신자별로 메시지를 모아 200ms 간격으로 차례로 보내 텔레그램 전송 제한을 피합니다.</span></li>
    <li><b>상태를 저장합니다</b>
      <span>새 공포일자-공포번호와 조문 스냅샷을 저장해, 같은 변경을 다음 시간에 또 알리지 않습니다.</span></li>
  </ol>

  <h2>받는 메시지 예시</h2>
  <div class="msg">🔔 <b>[✏️ 개정] 전주시 전체 조례</b>

• <b>조례명</b>: 전주시 ○○ 조례
• <b>지자체</b>: 전북특별자치도 전주시
• <b>구분</b>: 조례
• <b>공포일자</b>: 20260701 (공포번호: 1234)

🔗 국가법령정보센터에서 확인하기

📝 <b>변경된 조문</b>
제3조 (대상) 개정: 지원 대상은 <del>만 18세</del> <ins>만 19세</ins> 이하로 한다.</div>
  <p class="lead" style="font-size:.88rem">※ 위 내용은 형식을 보여주기 위한 가상의 예시입니다.</p>

  <h2>알아두면 좋은 점</h2>
  <div class="card">
    <table>
      <tr><th>지역 선택</th><td><code>/subscribe</code>로 목록을 보고 <code>/subscribe 창원</code>처럼 지역 이름이나 번호로 구독합니다. 해지는 <code>/unsubscribe 창원</code>입니다. 지역은 전북·전주·경남·창원·완주 중에서 고를 수 있습니다.</td></tr>
      <tr><th>지역을 추가할 때</th><td>이미 있는 조례를 전부 "신규"로 알리면 폭탄 알림이 되므로, 처음에는 몇 시간에서 하루 정도에 걸쳐 현재 상태만 기록하고 기존 조례는 알리지 않습니다.</td></tr>
      <tr><th>알림 지연</th><td>보통 최대 약 1시간입니다. 법제처에 공포 정보가 올라온 뒤 다음 정각 점검에서 감지됩니다. 보낼 알림이 한꺼번에 몰리면 나머지는 다음 정각에 이어서 보냅니다.</td></tr>
      <tr><th>처음 보는 조례</th><td>스냅샷이 없으면 조문 비교 없이 기본 정보만 보냅니다.</td></tr>
      <tr><th>API 오류</th><td>조회에 실패하면 그 회차는 빈 결과로 넘어가고, 상태를 갱신하지 않아 다음 정각에 다시 시도합니다.</td></tr>
      <tr><th>명령어</th><td><code>/search 유기견</code> 조례명 검색(5개 지역), <code>/subscribe</code> 지역 구독, <code>/unsubscribe</code> 구독 취소, <code>/의원</code> 전주시의회 의원 정보</td></tr>
    </table>
  </div>

  <footer>jeonju-ordinance-agent · Cloudflare Workers + Durable Object(SQLite) · 데이터 출처: 법제처 국가법령정보 Open API</footer>
</main>
</body>
</html>`;
