// 모든 페이지가 함께 쓰는 틀: 색과 글꼴, 상단 메뉴, 검색창, 공통 안내 문구, 없는 주소 안내.
import { TELEGRAM_BOT_NAME } from './config.js';
import { escapeHtml } from './format.js';
import { GLOW_CSS } from './glow.js';
import { REGIONS } from './regions.js';
import { renderHead } from './seo.js';

/** 지역 이름을 나열할 때는 어디서나 이 표기를 쓴다. */
export const REGION_NAMES = REGIONS.map(({ label }) => label).join('·');
export const REGION_NOTE = '전북은 도에서 만든 조례이고, 시군 조례는 전주·완주만 있습니다.';
/** 지연 시간 안내. 수집(크론 주기)과 웹 반영(cache.js)은 기준이 다르므로 나눠 적는다. */
export const DELAY_NOTE = '법제처에 올라온 조례를 수집하는 데 최대 약 1시간, 수집한 내용이 웹에 보이는 데 최대 5분 걸립니다.';

// 화면 효과는 Magic UI(shimmer-button, magic-card, blur-fade 등)를 CSS로 옮긴 것이다 (ARCHITECTURE.md 2.11).
// 저절로 움직이는 효과는 5초 안에 멈추고, 움직임 줄이기 설정이면 모두 꺼진다. 빛은 글자 뒤가 아니라 테두리에서 돌려 대비를 지킨다.
// 글자 대비 4.5:1, 입력칸 테두리(--field) 대비 3:1 이상이어야 한다 (test_ui.js가 계산한다).
export const GA_SCRIPT = `<script async src="https://www.googletagmanager.com/gtag/js?id=G-MJQHMQP33C"></script>
<script>globalThis.dataLayer=globalThis.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','G-MJQHMQP33C');</script>`;
const BASE_CSS = `  :root {
    --bg: #f7f8fa; --card: #ffffff; --text: #1c2330; --muted: #566072;
    --line: #dde2ea; --field: #737e90; --accent: #1d4ed8; --accent-bg: #e8f0fe; --on-accent: #ffffff;
    --new: #166534; --new-bg: #e6f6ec; --amend: #92400e; --amend-bg: #fdf1dc;
    --del: #a61b12; --del-bg: #fdecea; --code-bg: #eef1f6;
    --accent2: #6d28d9; --accent-bg2: #efe6ff; --new-bg2: #d3f0de; --amend-bg2: #fbe6b8;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #12161d; --card: #1a202b; --text: #e6e9ef; --muted: #a3adbd;
      --line: #2c3544; --field: #7d899c; --accent: #7aa7ff; --accent-bg: #1d2a45; --on-accent: #12161d;
      --new: #5bd08a; --new-bg: #14301f; --amend: #f0b45a; --amend-bg: #3a2a10;
      --del: #ffa198; --del-bg: #3d1c1a; --code-bg: #232b38;
      --accent2: #c4a5ff; --accent-bg2: #2d2450; --new-bg2: #1b402a; --amend-bg2: #4a3614;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--text);
    font: 16px/1.7 -apple-system, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif;
  }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
  header { background: var(--card); border-bottom: 1px solid var(--line); }
  header nav { display: flex; flex-wrap: wrap; gap: 4px; max-width: 760px; margin: 0 auto; padding: 0 8px; }
  header a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 10px; white-space: nowrap; border-bottom: 3px solid transparent; color: var(--text); text-decoration: none; }
  header a[aria-current] { border-color: var(--accent); color: var(--accent); font-weight: 700; }
  @media (max-width: 480px) { header nav { gap: 2px; padding: 0 4px; } header nav a { padding: 0 8px; } }
  main { max-width: 760px; margin: 0 auto; padding: 24px 16px 64px; }
  h1 { font-size: 1.7rem; line-height: 1.4; margin: 0 0 8px; }
  h2 { font-size: 1.2rem; margin: 40px 0 12px; }
  p { margin: 8px 0; }
  .lead { color: var(--muted); }
  a { color: var(--accent); }
  .tag { display: inline-block; padding: 1px 9px; border-radius: 99px; font-size: .85rem; font-weight: 600; }
  .tag.new { background: linear-gradient(135deg, var(--new-bg), var(--new-bg2)); color: var(--new); }
  .tag.amend { background: linear-gradient(135deg, var(--amend-bg), var(--amend-bg2)); color: var(--amend); }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin: 12px 0; }
  .button { display: inline-flex; align-items: center; min-height: 44px; padding: 9px 16px; border-radius: 8px; background: var(--accent-bg); font-weight: 600; text-decoration: none; }
  .button.primary { background: var(--accent); color: var(--on-accent); }
  .button.shimmer { position: relative; isolation: isolate; overflow: hidden; background: var(--line); }
  .button.shimmer::before {
    content: ""; position: absolute; z-index: -2; left: 50%; top: 50%; width: 120%; aspect-ratio: 1; translate: -50% -50%; rotate: 60deg;
    background: conic-gradient(transparent 50%, var(--accent), var(--accent2), transparent); animation: spin 2.4s linear 2;
  }
  .button.shimmer::after { content: ""; position: absolute; z-index: -1; inset: 2px; border-radius: 6px; background: linear-gradient(135deg, var(--accent-bg), var(--accent-bg2)); }
  .cta { display: flex; flex-wrap: wrap; gap: 10px; margin: 20px 0; }
  .chips, .pager { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 16px 0; }
  .back { margin: 0 0 16px; }
  .chips a, .pager a, .back a {
    display: inline-flex; align-items: center; min-height: 44px; padding: 7px 16px; border: 1px solid var(--line); border-radius: 99px;
    background: var(--card); color: var(--text); text-decoration: none;
  }
  .chips a[aria-current] { background: linear-gradient(135deg, var(--accent-bg), var(--accent-bg2)); border-color: var(--accent); color: var(--accent); font-weight: 700; animation: pop .35s ease-out; }
  summary { min-height: 44px; padding: 9px 0; color: var(--accent); cursor: pointer; }
  footer { margin-top: 40px; color: var(--muted); font-size: .88rem; }
  .search { display: flex; gap: 8px; margin: 16px 0; }
  .search input {
    flex: 1; min-width: 0; min-height: 44px; padding: 10px 14px; border: 1px solid var(--field); border-radius: 8px;
    background: var(--card); color: var(--text); font: inherit;
  }
  .search button { min-height: 44px; padding: 10px 20px; border: 0; border-radius: 8px; background: var(--accent); color: var(--on-accent); font: inherit; font-weight: 600; cursor: pointer; }
  .button, .chips a, .pager a, .back a, .search button { transition: transform .15s ease-out; }
  .button:active, .chips a:active, .pager a:active, .back a:active, .search button:active { transform: scale(.97); }
  @keyframes spin { to { transform: rotate(1turn); } }
  @keyframes pop { from { opacity: .5; transform: scale(.9); } 60% { transform: scale(1.04); } }
  ${GLOW_CSS}
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation: none !important; transition: none !important; }
    :active { transform: none !important; }
  }`;

const MENU = [['/', '메인'], ['/recent', '최근 변경'], ['/search', '통합 검색'], ['/minutes', '회의록'], ['/about', '소개']];

/**
 * @param {Object} options
 * @param {string} options.title 이스케이프한 제목
 * @param {string} options.body main 안의 HTML
 * @param {string} [options.section] 지금 페이지가 속한 메뉴의 주소
 * @param {boolean} [options.isSubpage] 메뉴의 페이지 자체가 아니라 그 아래 페이지인지
 * @param {string} [options.css]
 * @param {string} [options.script] <script> 요소
 * @param {Object} [options.head] 나머지는 seo.js renderHead()로 간다: description, path, robots, jsonLd. path가 없으면 색인하지 않는 페이지다
 */
export function renderPage({ title, body, section, isSubpage = false, css = '', script = '', ...head }) {
  const links = MENU.map(([href, label]) => `<a href="${href}"${href === section ? ` aria-current="${isSubpage ? 'true' : 'page'}"` : ''}>${label}</a>`);
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="google-site-verification" content="RmuK9R580IXBq83mE3Jmhpr_2bYlWVKdK6Ql3bBtqVw">
<meta name="naver-site-verification" content="15e46c3187618e15a029a195e7136835d0ea9dd6">
${GA_SCRIPT}
<meta name="viewport" content="width=device-width, initial-scale=1">
${renderHead({ title, ...head })}
<style>
${BASE_CSS}
${css}
</style>
</head>
<body>
<header><nav aria-label="주요 메뉴">${links.join('')}</nav></header>
<main>
${body}
</main>
${script}
</body>
</html>`;
}

/** 검색창. 기본은 통합 검색(/search)이다. 글자 수 제한은 search.js와 같아야 한다. region과 type이 있으면 그 지역과 종류 탭을 유지한다. */
export const renderSearchForm = ({ q = '', region = '', type = '', action = '/search', label = '조례·회의록 검색', example = '주차장, 유기견' } = {}) => `<form class="search" action="${action}" method="get" role="search">
    <input type="search" name="q" aria-label="${label}" placeholder="${label} (예: ${example})" required minlength="2" maxlength="50" value="${escapeHtml(q)}">${
  region ? `<input type="hidden" name="region" value="${escapeHtml(region)}">` : ''}${type ? `<input type="hidden" name="type" value="${escapeHtml(type)}">` : ''}
    <button type="submit">검색</button>
  </form>`;

/** @returns {string} 텔레그램 봇 주소. 봇 이름이 비었거나 형식에 맞지 않으면 빈 문자열 */
export function telegramBotUrl(botName) {
  const name = (botName ?? '').replace(/^@/, '');
  return /^\w{5,32}$/.test(name) ? `https://t.me/${name}` : '';
}

/** 알림 신청 버튼. 봇 이름(config.js의 TELEGRAM_BOT_NAME)이 없으면 아무것도 그리지 않는다. */
export function renderBotButton(botName = TELEGRAM_BOT_NAME) {
  const url = telegramBotUrl(botName);
  return url ? `<a class="button shimmer" href="${url}" target="_blank" rel="noopener noreferrer">텔레그램으로 알림 받기</a>` : '';
}

/** 없는 주소 (404) */
export const renderNotFoundPage = () => renderPage({
  title: '페이지를 찾을 수 없습니다',
  body: `  <h1>페이지를 찾을 수 없습니다</h1>
  <p>주소가 잘렸거나 바뀌었을 수 있습니다. 찾던 조례가 있다면 아래에서 다시 찾아보세요.</p>
  <p class="cta"><a class="button primary" href="/recent">최근 변경 보기</a><a class="button" href="/search">통합 검색</a></p>`,
});
