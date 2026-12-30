// 소개 페이지 (GET /about). 이용자가 할 수 있는 일을 먼저 보여주고, 동작 원리와 기술 설명은 접어 둔다.
import { GLOW_SCRIPT } from './glow.js';
import { DELAY_NOTE, REGION_NAMES, REGION_NOTE, renderBotButton, renderPage } from './layout.js';
import { COUNCIL_NAMES, MINUTES_REGIONS, REGIONS } from './regions.js';
import { SITE_DESCRIPTION, SITE_NAME } from './seo.js';
import whySummaries from './why.json';

/** 소개의 숫자 [이름, 값, 단위]. 코드와 데이터에서 확인되는 것만 넣는다. 확인 주기는 wrangler.jsonc의 크론과 같아야 한다 (test_ui.js). */
const STATS = [
  ['살펴보는 지역', REGIONS.length, '곳'],
  ['의회 회의록 요약', whySummaries.length, '건'],
  ['새 조례 확인', 1, '시간마다'],
];

/** 안내 카드 모음. 메인(home.js)도 쓴다. */
export const FEATURES_CSS = `  .features { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; list-style: none; margin: 0; padding: 0; }
  .features li { padding: 18px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; color: var(--muted); font-size: .94rem; word-break: keep-all; }
  .features b { display: block; margin-bottom: 4px; color: var(--text); font-size: 1.05rem; }`;

const ABOUT_CSS = `  .hero {
    position: relative; isolation: isolate; overflow: hidden; margin-bottom: 40px; padding: clamp(28px, 7vw, 52px) clamp(18px, 5vw, 40px);
    background: var(--card); border: 1px solid var(--line); border-radius: 20px;
  }
  .hero::before {
    content: ""; position: absolute; z-index: -1; inset: 0; background: radial-gradient(circle, var(--line) 1.5px, transparent 2px) 0 0 / 20px 20px;
    -webkit-mask-image: radial-gradient(ellipse at 85% 0, #000, transparent 75%); mask-image: radial-gradient(ellipse at 85% 0, #000, transparent 75%);
  }
  .hero > * { animation: blur-fade .5s ease-out both; }
  .hero > :nth-child(2) { animation-delay: .08s; }
  .hero > :nth-child(3) { animation-delay: .16s; }
  .hero > :nth-child(4) { animation-delay: .24s; }
  .hero h1 {
    font-size: clamp(1.8rem, 6.5vw, 2.6rem); line-height: 1.3; letter-spacing: -.02em; word-break: keep-all; text-wrap: balance;
    background: linear-gradient(90deg, var(--accent), var(--accent2), var(--accent)) 0 0 / 200% 100%; -webkit-background-clip: text; background-clip: text; color: transparent;
    animation: blur-fade .5s ease-out both, gradient 4s ease-in-out;
  }
  @keyframes blur-fade { from { opacity: 0; transform: translateY(8px); filter: blur(6px); } }
  @keyframes gradient { from { background-position: 200% 0; } }
  @media (forced-colors: active) { .hero h1 { background: none; color: CanvasText; } }
  .stats { display: flex; flex-wrap: wrap; gap: 12px 32px; margin: 28px 0 0; }
  .stats div { display: flex; flex-direction: column-reverse; }
  .stats dt { color: var(--muted); font-size: .88rem; }
  .stats dd { margin: 0; font-weight: 600; }
  .stats b { font-size: 1.8rem; line-height: 1.3; font-variant-numeric: tabular-nums; }
${FEATURES_CSS}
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
  .msg {
    background: var(--card); border: 1px solid var(--line); border-left: 4px solid var(--accent);
    border-radius: 8px; padding: 14px 16px; font-size: .94rem; white-space: pre-wrap;
  }
  .msg ins { font-weight: 700; }
  svg { width: 100%; height: auto; display: block; }
  svg text { fill: var(--text); font: 600 13px -apple-system, "Segoe UI", "Malgun Gothic", sans-serif; }
  svg .sub { fill: var(--muted); font-weight: 400; font-size: 11px; }
  svg .box { fill: var(--card); stroke: var(--line); stroke-width: 1.5; }
  svg .hot { fill: var(--accent-bg); stroke: var(--accent); stroke-width: 1.5; }
  svg .arrow { stroke: var(--muted); stroke-width: 1.5; fill: none; }
  svg .head { fill: var(--muted); }
  .card dt { font-weight: 700; }
  .card dd { margin: 0 0 12px; }
  .card dd:last-child { margin-bottom: 0; }`;

/** @param {{ botName?: string }} [options] 봇 이름. 기본은 config.js의 TELEGRAM_BOT_NAME */
export function renderAboutPage({ botName } = {}) {
  const botButton = renderBotButton(botName);
  return renderPage({
    title: `${SITE_NAME} 소개`,
    description: '조례 알림이 다루는 지역과 자료 출처, 텔레그램 알림 사용법, 동작 원리를 안내합니다.',
    path: '/about',
    section: '/about',
    css: ABOUT_CSS,
    script: GLOW_SCRIPT,
    body: `  <section class="hero">
  <h1>${SITE_NAME} 소개</h1>
  <p class="lead">${REGION_NAMES} ${REGIONS.length}개 지역의 조례를 매시간 확인해, 새로 생기거나 고쳐진 조례와 바뀐 조문을 보여줍니다.</p>
  <p class="cta"><a class="button primary" href="/recent">최근 변경 보기</a><a class="button" href="/search">통합 검색</a>${botButton}</p>
  <dl class="stats">${STATS.map(([name, value, unit]) => `<div><dt>${name}</dt><dd><b>${value}</b>${unit}</dd></div>`).join('')}</dl>
  </section>

  <section id="about">
  <h2>${SITE_NAME}은 어떤 서비스인가요?</h2>
  <p>${SITE_DESCRIPTION} 최근 변경 목록과 조례·회의록 검색은 웹에서 보고, 새 소식은 텔레그램으로 받습니다.</p>
  <p>조례 정보와 조문은 법제처 <a href="https://www.law.go.kr/" target="_blank" rel="noopener noreferrer">국가법령정보센터</a>에서, 이유 요약은 <a href="https://council.jeonju.go.kr/" target="_blank" rel="noopener noreferrer">전주시의회</a>와 완주군의회 회의록에서, 안건과 발언은 전주시의회와 <a href="https://r.jbstatecouncil.jeonbuk.kr/" target="_blank" rel="noopener noreferrer">전북특별자치도의회</a> 회의록, 국회도서관 <a href="https://clik.nanet.go.kr/" target="_blank" rel="noopener noreferrer">지방의정포털</a>의 완주군의회 회의록에서 가져옵니다.</p>
  </section>

  <h2>이런 것을 볼 수 있습니다</h2>
  <ul class="features">
    <li><b>무엇이 바뀌었나</b> 바뀐 조문의 전과 후를 비교해 달라진 말을 표시합니다.</li>
    <li><b>왜 만들어졌나, 왜 바뀌었나</b> 전주시와 완주군 조례 일부는 의회 회의록에서 찾은 이유를 요약해 보여줍니다.</li>
    <li><b>한 번에 찾기</b> “유기견”처럼 평소 쓰는 말로 조례 이름과 의회 회의록을 함께 찾습니다. <a href="/search">검색하기</a></li>
    <li><b>회의에서 무슨 말이 오갔나</b> ${COUNCIL_NAMES} 회의록에서 안건과 발언을 찾습니다. <a href="/minutes">회의록 보기</a></li>
  </ul>

  <h2>자주 묻는 질문</h2>
  <dl class="card">
    <dt>어떤 조례를 다루나요?</dt>
    <dd>${REGION_NAMES}의 조례입니다. ${REGION_NOTE}</dd>
    <dt>바뀐 조례는 언제 볼 수 있나요?</dt>
    <dd>${DELAY_NOTE}</dd>
    <dt>공식 자료인가요?</dt>
    <dd>법제처 국가법령정보 자료를 바탕으로 만든 안내입니다. 정확한 내용과 효력은 각 조례의 원문에서 확인하세요.</dd>
  </dl>

  <details>
    <summary>텔레그램 알림 사용법과 메시지 예시</summary>
    ${botButton ? '' : '<p>봇 주소는 아직 이 페이지에 공개하지 않았습니다. 아래는 봇을 이미 쓰는 분을 위한 안내입니다.</p>'}
    <ul>
      <li><code>/subscribe</code> 지역 목록 보기, <code>/subscribe 완주</code> 지역 구독, <code>/unsubscribe 완주</code> 구독 취소</li>
      <li><code>/search 유기견</code> ${REGIONS.length}개 지역의 조례명과 ${MINUTES_REGIONS.join('·')} 회의록 검색</li>
      <li><code>/의원</code> 전주시의회 의원 정보</li>
    </ul>
    <div class="msg">🔔 <b>[✏️ 개정] 전주시 전체 조례</b>

• <b>조례명</b>: 전주시 ○○ 조례
• <b>지자체</b>: 전북특별자치도 전주시
• <b>구분</b>: 조례
• <b>공포일자</b>: 2026-07-01 (공포번호: 1234)

🔗 국가법령정보센터에서 확인하기

📝 <b>변경된 조문</b>
제3조 (대상) 개정: 지원 대상은 <del>만 18세</del> <ins>만 19세</ins> 이하로 한다.</div>
    <p><small>※ 형식을 보여주기 위한 가상의 예시입니다.</small></p>
  </details>

  <details>
    <summary>동작 원리와 기술 설명</summary>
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
  <ol class="steps">
    <li><b>매시 정각에 깨어납니다</b>
      <span>Cloudflare 크론 트리거(<code>0 * * * *</code>)가 Worker의 <code>monitor()</code>를 실행합니다.</span></li>
    <li><b>감시 목록의 조례를 조회합니다</b>
      <span>${REGION_NAMES} 지역별로 법제처 Open API에서 최신 조례 목록을 가져옵니다. 최신 목록은 매번 확인하고, 오래된 목록은 여러 번에 나눠 차례로 확인합니다.</span></li>
    <li><b>이전 기록과 비교합니다</b>
      <span>조례마다 <code>공포일자-공포번호</code> 값을 만들어 저장된 값과 비교합니다.
        기록이 아예 없으면 <span class="tag new">🆕 신규 제정</span>,
        기록은 있는데 값이 다르면 <span class="tag amend">✏️ 개정</span>으로 판단합니다. 법제처가 폐지로 표시한 조례는 🗑️ 폐지로 알립니다. 같으면 아무것도 하지 않습니다.</span></li>
    <li><b>바뀐 조문을 찾아냅니다</b>
      <span>변경된 조례만 본문을 다시 받아 지난번에 저장해 둔 조문 스냅샷과 단어 단위로 비교합니다.
        조문별로 신설·개정·삭제를 구분하고, 개정은 추가/삭제된 단어를 표시합니다.</span></li>
    <li><b>받을 사람을 정합니다</b>
      <span>조례가 속한 지역을 <code>/subscribe</code>로 구독한 사람에게 보냅니다. 전북·전주는 기본 수신자에게도 보내고, 완주는 직접 구독한 사람에게만 보냅니다. 여러 지역에 걸려도 한 번만 보냅니다.</span></li>
    <li><b>텔레그램으로 보냅니다</b>
      <span>수신자별로 메시지를 모아 200ms 간격으로 차례로 보내 텔레그램 전송 제한을 피합니다.</span></li>
    <li><b>상태를 저장합니다</b>
      <span>새 공포일자-공포번호와 조문 스냅샷을 저장해, 같은 변경을 다음 시간에 또 알리지 않습니다.</span></li>
  </ol>
    <ul>
      <li><b>지역을 추가할 때</b>: 이미 있는 조례를 모두 신규로 알리지 않도록, 처음에는 몇 시간에서 하루에 걸쳐 현재 상태만 기록합니다.</li>
      <li><b>알림이 몰릴 때</b>: 한 번에 보내지 못한 알림은 다음 정각에 이어서 보냅니다.</li>
      <li><b>처음 보는 조례</b>: 저장해 둔 조문이 없으면 비교 없이 기본 정보만 보냅니다.</li>
      <li><b>API 오류</b>: 조회에 실패하면 상태를 바꾸지 않고 다음 정각에 다시 시도합니다.</li>
      <li><b>구성</b>: Cloudflare Workers + Durable Object(SQLite)</li>
    </ul>
  </details>

  <footer><p>데이터 출처: 법제처 국가법령정보 Open API</p></footer>`,
  });
}
