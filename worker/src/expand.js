// /recent, /search, /minutes 카드를 페이지 이동 없이 펼치고 🔗로 상세 페이지 주소를 복사하는 브라우저 스크립트. 내용은 펼칠 때 /recent/:id?panel=1에서 받는다 (ARCHITECTURE.md 2.10).
// 스크립트가 꺼져 있으면 아래 링크들은 그대로 상세 페이지(/recent/:id)로 간다. 변경 이력이 없는 검색 결과의 조례명은 원문을 새 탭으로 여는 링크(target)라서 건드리지 않는다.
// 함수를 toString()으로 넣으면 번들러가 끼워 넣는 코드 때문에 깨질 수 있어 문자열로 둔다. 백틱과 역슬래시는 쓰지 말 것.
export const EXPAND_SCRIPT = `<script>
(() => {
  const states = new WeakMap(); // 카드 → { path, done }: 받았거나 받는 중인 내용
  const titleOf = (card) => card.querySelector('h2 a');

  const show = (card, open) => {
    const { path } = states.get(card);
    card.querySelector('.panel').hidden = !open;
    titleOf(card).setAttribute('aria-expanded', open);
    for (const link of card.querySelectorAll('.history a')) {
      if (open && link.pathname === path) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
  };

  const load = async (card, state) => {
    const panel = card.querySelector('.panel');
    panel.innerHTML = '<p role="status">불러오는 중입니다…</p>';
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 15000);
    let html = null;
    try {
      const res = await fetch(state.path + '?panel=1' + state.query, { signal: abort.signal });
      if (res.ok) html = await res.text();
    } catch { /* 아래에서 안내한다 */ }
    clearTimeout(timer);
    if (states.get(card) !== state) return; // 그사이 다른 변경을 눌렀다
    if (html === null) state.path = null; // 다시 펼치면 다시 받는다
    panel.innerHTML = html ?? '<p role="status">내용을 불러오지 못했습니다. 접었다가 다시 펼치거나 <a href="' + state.href + '">상세 페이지에서 보기</a>를 눌러 주세요.</p>';
  };

  const expand = async (card, link) => {
    const path = link.pathname;
    let state = states.get(card);
    if (state?.path !== path) {
      state = { path, href: path, query: link.search ? '&' + link.search.slice(1) : '' }; // /minutes는 강조할 검색어를 넘긴다
      states.set(card, state);
      state.done = load(card, state);
    }
    show(card, true);
    await state.done;
    if (!link.hash || states.get(card) !== state || card.querySelector('.panel').hidden) return;
    document.getElementById(path.split('/').pop() + '-' + link.hash.slice(1))?.scrollIntoView();
  };

  const toast = document.createElement('p');
  toast.className = 'toast';
  toast.setAttribute('role', 'status');
  document.querySelector('main').appendChild(toast);
  let toastTimer;
  const notify = (text, ms) => {
    clearTimeout(toastTimer);
    toast.textContent = text;
    toastTimer = setTimeout(() => { toast.textContent = ''; }, ms);
  };

  // 복사할 수 없으면(http, 권한 거부, 일부 앱 안 브라우저) 길게 눌러 복사하거나 열 수 있게 주소를 카드에 보여준다.
  const showUrl = (card, url) => {
    if (card.querySelector('.manual')) return;
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.textContent = url;
    const box = document.createElement('p');
    box.className = 'manual';
    box.appendChild(link);
    const panel = card.querySelector('.panel');
    if (panel) card.insertBefore(box, panel);
    else card.appendChild(box);
  };

  const copy = async (share) => {
    try {
      await navigator.clipboard.writeText(share.href); // 누른 직후에 불러야 한다. 앞에 await를 두면 Safari가 거부한다
      notify('링크 복사됨', 2000);
    } catch {
      showUrl(share.closest('.change, .said, .copy'), share.href); // .said와 .copy는 안건 화면의 논의 (minutesPage.js)
      notify('복사하지 못했습니다. 화면에 나온 주소를 길게 눌러 복사해 주세요.', 5000);
    }
  };

  for (const share of document.querySelectorAll('.share')) {
    share.setAttribute('role', 'button');
    const of = share.getAttribute('data-of'); // 무엇의 주소인지 (recent.js renderShareLink)
    share.setAttribute('aria-label', (of ? of + ' ' : '') + '링크 복사');
    share.querySelector('.label').textContent = '링크 복사';
  }

  document.querySelectorAll('.change h2 a').forEach((title, i) => {
    if (title.getAttribute('target')) return;
    const panel = document.createElement('div');
    panel.id = 'panel-' + i;
    title.closest('.change').appendChild(panel);
    panel.className = 'panel';
    panel.hidden = true;
    title.setAttribute('aria-expanded', 'false');
    title.setAttribute('aria-controls', panel.id);
  });

  document.addEventListener('click', (event) => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const share = event.target.closest('.share');
    if (share) {
      event.preventDefault();
      copy(share);
      return;
    }
    const link = event.target.closest('.change h2 a, .history a, .badge, .fold');
    if (!link || link.getAttribute('target')) return;
    event.preventDefault();
    const card = link.closest('.change');
    const title = titleOf(card);
    const isOpen = !card.querySelector('.panel').hidden;
    if (link.matches('.fold')) {
      show(card, false);
      title.focus({ preventScroll: true });
      title.scrollIntoView({ block: 'nearest' });
    } else if (isOpen && (link === title || link.getAttribute('aria-current'))) show(card, false);
    else expand(card, link);
  });

  // role="button"은 스페이스로도 눌려야 한다. 엔터는 링크라서 원래 눌린다.
  document.addEventListener('keydown', (event) => {
    if (event.key !== ' ' || !event.target.matches('.share')) return;
    event.preventDefault();
    event.target.click();
  });
})();
</script>`;

/** 접어 둔 발언의 주소(#s번호)로 들어오면 그 묶음을 펼친다. 스스로 펼치지 않는 브라우저가 있다. 백틱과 역슬래시는 쓰지 말 것. */
export const REVEAL_SCRIPT = `<script>
(() => {
  const reveal = () => {
    const target = document.getElementById(location.hash.slice(1));
    const group = target?.closest('details');
    if (!group) return;
    group.setAttribute('open', '');
    target.scrollIntoView();
  };
  reveal();
  addEventListener('hashchange', reveal);
})();
</script>`;
