// 메인 페이지 (GET /). 황혼 도시 히어로 아래에 최근 변경 조례를 날짜별로 보여준다. 서비스 설명은 소개(guide.js, /about)에 있다 (ARCHITECTURE.md 2.15).
import { EXPAND_SCRIPT } from './expand.js';
import { GLOW_SCRIPT } from './glow.js';
import { FEATURES_CSS } from './guide.js';
import { DELAY_NOTE, REGION_NAMES, REGION_NOTE, renderBotButton, renderPage, renderSearchForm } from './layout.js';
import { LIST_CSS, dateOf, emptyNoteFor, recentHref, renderItem, renderRegionNav } from './recent.js';
import { ALL, COUNCIL_NAMES, MINUTES_SOURCES, REGIONS } from './regions.js';
import { SITE_DESCRIPTION, siteLd } from './seo.js';
import whySummaries from './why.json';

/** 메인에 보여줄 건수. 나머지는 /recent로 잇는다. */
export const FEED_SIZE = 10;
/** minutes/에 있는 회의록 수. 메인을 열 때마다 회의 목록(약 0.6MB)을 읽지 않으려고 적어 둔다. 실제와 다르면 test_home.js가 실패한다. */
const MINUTES_COUNT = 2189;
const count = (n) => `${n.toLocaleString('en-US')}건`;

// --- 도시 그림. [너비, 높이]를 왼쪽부터 이어 붙인다. 너비의 합은 1200이다. ---
const GROUND = 120;
const FAR = [[120, 70], [90, 92], [110, 64], [100, 80], [80, 56], [130, 66], [90, 50], [110, 68], [80, 54], [100, 84], [90, 62], [100, 90]];
const NEAR = [[70, 86], [52, 60], [76, 98], [62, 48], [58, 74], [66, 40], [54, 58], [60, 34], [48, 46], [56, 24], [46, 38], [54, 26],
  [60, 44], [52, 32], [58, 56], [64, 42], [56, 72], [68, 50], [74, 94], [66, 80]];

const skyline = (buildings) => `M0 ${GROUND}${buildings.map(([width, height]) => `V${GROUND - height}h${width}`).join('')}V${GROUND}z`;

/** 불 켜진 창. 매번 같은 창이 켜지도록 위치로 정하고, 세 무리로 나눠 두 무리만 잠깐 깜빡인다. */
function litWindows() {
  const groups = ['', '', ''];
  let left = 0;
  let lit = 0;
  for (const [width, height] of NEAR) {
    for (let x = left + 9; x + 12 < left + width; x += 14) {
      for (let y = GROUND - height + 9; y < 100; y += 13) {
        if ((x * 3 + y * 5) % 7 < 3) groups[{ 0: 1, 4: 2 }[lit++ % 9] ?? 0] += `M${x} ${y}h6v5h-6z`;
      }
    }
    left += width;
  }
  return groups;
}

const [steady, ...twinkling] = litWindows();
const CITY = `<div class="city" aria-hidden="true">
    <svg viewBox="0 0 1200 ${GROUND}" preserveAspectRatio="xMidYMax slice"><path class="far" d="${skyline(FAR)}"/><path class="near" d="${skyline(NEAR)}"/><path class="window" d="${steady}"/>${
  twinkling.map((d) => `<path class="window lit" d="${d}"/>`).join('')}</svg>
    <div class="signs">${REGIONS.map(({ label }) => `<span class="sign">${label}</span>`).join('')}</div>
  </div>`;

// 글자는 .sky 위에만 둔다. 노을과 밝은 배경으로 이어지는 색은 글자가 없는 .city에만 깔아 대비를 지킨다 (test_home.js가 계산한다).
const HOME_CSS = `${LIST_CSS}
${FEATURES_CSS}
  main { max-width: none; padding: 0; }
  .wrap { max-width: 760px; margin: 0 auto; padding: 16px 16px 64px; }
  .hero {
    --dusk-top: #13182b; --dusk-low: #353257; --dusk-plate: #161d30; --dusk-ink: #fffaf2; --dusk-soft: #ebe6de; --dusk-focus: #ffd27d;
    color: var(--dusk-ink);
  }
  .hero :focus-visible { outline-color: var(--dusk-focus); }
  .sky { padding: 20px 16px 12px; background: linear-gradient(var(--dusk-top), var(--dusk-low)); text-align: center; }
  .sky > * { max-width: 560px; margin-left: auto; margin-right: auto; }
  .hero h1 { margin-bottom: 0; font-size: clamp(1.55rem, 5.5vw, 2.4rem); line-height: 1.3; letter-spacing: -.02em; word-break: keep-all; text-wrap: balance; }
  .hero .lead { color: var(--dusk-soft); line-height: 1.55; word-break: keep-all; text-wrap: balance; }
  .hero .eyebrow { margin-top: 0; margin-bottom: 4px; color: var(--dusk-soft); font-size: .88rem; }
  .hero .search { margin-top: 12px; margin-bottom: 10px; }
  .hero .cta { justify-content: center; margin-top: 0; margin-bottom: 0; }
  .city { position: relative; overflow: hidden; height: clamp(88px, 10.5vw, 260px); background: linear-gradient(var(--dusk-low), #66455d 35%, #b86d5c 65%, #d99562 82%, var(--bg)); }
  .city svg { display: block; width: 100%; height: 100%; -webkit-mask-image: linear-gradient(#000 65%, transparent); mask-image: linear-gradient(#000 65%, transparent); }
  .far { fill: #4a3b5c; }
  .near { fill: #161b2e; }
  .window { fill: #ffd991; opacity: .85; }
  .lit { animation: twinkle 1.4s ease-in-out 2; }
  .lit:last-child { animation-delay: .9s; }
  .signs { position: absolute; left: 0; right: 0; bottom: 14px; display: flex; justify-content: space-evenly; align-items: flex-end; max-width: 760px; margin: 0 auto; }
  .sign {
    position: relative; margin-bottom: 16px; padding: 1px 9px; border: 1px solid #a98d62; border-radius: 5px; background: var(--dusk-plate); color: var(--dusk-ink);
    font-size: .8rem; font-weight: 600; animation: sign-in .6s ease-out both;
  }
  .sign::after { content: ""; position: absolute; left: 50%; top: 100%; width: 2px; height: 16px; background: #a98d62; }
  .sign:nth-child(even) { margin-bottom: 32px; animation-delay: .15s; }
  .sign:nth-child(even)::after { height: 32px; }
  @keyframes twinkle { 50% { opacity: .25; } }
  @keyframes sign-in { from { opacity: 0; transform: translateY(-8px); } }
  .feed > h2 { margin: 0; }
  .feed .chips { margin: 10px 0 12px; }
  .day { margin: 16px 0 0; color: var(--muted); font-size: .9rem; font-weight: 700; }
  .features a { display: inline-flex; align-items: center; min-height: 44px; }
  @media (max-width: 480px) {
    .feed .chips { gap: 4px; }
    .feed .chips a { padding: 7px 8px; }
  }
  @media (min-width: 700px) { .sky { padding-top: 40px; } }`;

/** 최신순 목록을 공포일별로 묶는다. 순서는 그대로 둔다. */
const renderDays = (items) => [...Map.groupBy(items, dateOf)].map(([day, list]) => `<p class="day">${day} 공포</p>
  <ol class="changes">
    ${list.map(renderItem).join('\n    ')}
  </ol>`).join('\n  ');

function renderFeed(recent) {
  if (!recent) return '<div class="card">최근 변경을 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.</div>';
  if (recent.items.length === 0) return `<div class="card">${emptyNoteFor({ region: ALL, whyOnly: false, isFirst: true })}</div>`;
  return `${renderDays(recent.items.slice(0, FEED_SIZE))}
  <p class="pager"><a class="more" href="/recent">최근 변경 전체 ${count(recent.total)} 보기</a></p>`;
}

/**
 * @param {Object} [options]
 * @param {{ total: number, items: Object[] }|null} [options.recent] recent.js listPage()의 전체 지역 첫 쪽. 읽지 못했으면 null
 * @param {string} [options.botName] 봇 이름. 기본은 config.js의 TELEGRAM_BOT_NAME
 */
export function renderHomePage({ recent = null, botName } = {}) {
  const botButton = renderBotButton(botName);
  return renderPage({
    title: '조례 알림 - 우리 지역 조례가 바뀌면 알려드립니다',
    description: '전북·전주·완주 조례 변경을 매시간 확인해 바뀐 조문과 이유를 보여줍니다.',
    path: '/',
    jsonLd: [siteLd(SITE_DESCRIPTION)],
    section: '/',
    css: HOME_CSS,
    script: EXPAND_SCRIPT + GLOW_SCRIPT,
    body: `  <section class="hero">
  <div class="sky">
    <p class="eyebrow">지역 ${REGIONS.length}곳 · 1시간마다 확인</p>
    <h1>우리 지역 조례가 바뀌면 알려드립니다</h1>
    <p class="lead">${REGION_NAMES}의 새 조례와 바뀐 조문을 모아 보여줍니다.</p>
    ${renderSearchForm()}${botButton && `\n    <p class="cta">${botButton}</p>`}
  </div>
  ${CITY}
  </section>

  <div class="wrap">
  <section class="feed">
  <h2>최근 변경된 조례</h2>
  ${renderRegionNav(ALL, (name) => (name === ALL ? '/' : recentHref(name)))}
  ${renderFeed(recent)}
  </section>

  <h2>함께 볼 수 있는 자료</h2>
  <ul class="features">
    <li><b>왜 만들어졌나, 왜 바뀌었나</b> 전주시와 완주군 조례의 배경을 의회 회의록에서 찾아 요약했습니다. 요약 ${count(whySummaries.length)}. <br/><a href="${recentHref(ALL, { whyOnly: true })}">이유 있는 조례 보기</a></li>
    <li><b>의회 회의록</b> ${COUNCIL_NAMES} 회의록 ${count(MINUTES_COUNT)}에서 안건과 발언을 찾습니다. <br/><a href="/minutes">회의록 보기</a></li>
  </ul>

  <footer>
    <p>${REGION_NOTE}</p>
    <p>${DELAY_NOTE}</p>
    <p>출처: 법제처 국가법령정보 Open API, ${MINUTES_SOURCES}.<a href="/about">서비스 소개</a></p>
  </footer>
  </div>`,
  });
}
