// 카드 위에서 마우스를 따라다니는 은은한 빛 (Magic UI의 magic-card를 옮긴 것). 마우스를 쓰고 움직임 줄이기를 켜지 않은 기기에서만 동작한다.
// 스크립트는 마우스 위치만 알려 주고 모양은 CSS가 정한다. expand.js와 같은 이유로 문자열로 둔다.
const MEDIA = '(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)';
const CARDS = ['.change', '.features li'];
const each = (suffix) => CARDS.map((card) => card + suffix).join(', ');

// ::before는 빛, ::after는 떠오른 카드의 아래 가장자리에서 hover가 깜빡이지 않게 받쳐 주는 투명한 띠다. 펼친 카드는 읽는 중이므로 띄우지 않는다.
export const GLOW_CSS = `@media ${MEDIA} {
    ${each('')} { position: relative; isolation: isolate; transition: transform .2s ease-out; }
    ${each('::before')} {
      content: ""; position: absolute; z-index: -1; inset: -1px; border: 1px solid transparent; border-radius: inherit; pointer-events: none;
      background: radial-gradient(260px circle at var(--x, 50%) var(--y, 0), var(--accent-bg), var(--card)) padding-box,
        radial-gradient(260px circle at var(--x, 50%) var(--y, 0), var(--accent2), var(--line)) border-box;
      opacity: 0; transition: opacity .25s;
    }
    ${each('::after')} { content: ""; position: absolute; inset: 100% 0 -4px; }
    ${each(':hover::before')} { opacity: 1; }
    ${each(':not(:has([aria-expanded="true"])):hover')} { transform: translateY(-2px); }
  }`;

export const GLOW_SCRIPT = `<script>
(() => {
  if (!globalThis.matchMedia?.('${MEDIA}').matches) return;
  let last = null;
  document.addEventListener('pointermove', (event) => {
    if (!last) {
      requestAnimationFrame(() => {
        const { target, clientX, clientY } = last;
        last = null;
        const card = target.closest?.('${CARDS.join(', ')}');
        if (!card) return;
        const box = card.getBoundingClientRect();
        card.style.setProperty('--x', clientX - box.left + 'px');
        card.style.setProperty('--y', clientY - box.top + 'px');
      });
    }
    last = event;
  }, { passive: true });
})();
</script>`;
