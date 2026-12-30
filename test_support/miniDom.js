// 페이지에 넣은 스크립트를 브라우저 없이 실행해 보는 최소 DOM. 우리 페이지가 쓰는 만큼만 구현한다(배치와 CSS는 다루지 않는다).
import vm from 'node:vm';

const VOID = new Set(['meta', 'input', 'br', 'img', 'link']);
const decode = (text) => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&');

class El {
  constructor(tag, attrs = {}) { Object.assign(this, { tag, attrs, children: [], parent: null, scrolled: 0 }); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  removeAttribute(name) { delete this.attrs[name]; }
  get id() { return this.attrs.id ?? ''; }
  set id(value) { this.attrs.id = value; }
  get className() { return this.attrs.class ?? ''; }
  set className(value) { this.attrs.class = value; }
  get hidden() { return 'hidden' in this.attrs; }
  set hidden(value) { if (value) this.attrs.hidden = ''; else delete this.attrs.hidden; }
  get url() { return new URL(this.attrs.href, 'https://worker.test/recent'); }
  get href() { return this.url.href; }
  get pathname() { return this.url.pathname; }
  get search() { return this.url.search; }
  get hash() { return this.url.hash; }
  get textContent() { return this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join(''); }
  set textContent(text) { this.children = text === '' ? [] : [String(text)]; }
  set innerHTML(html) { this.children = []; parseInto(this, html); }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  insertBefore(child, next) { child.parent = this; this.children.splice(this.children.indexOf(next), 0, child); return child; }
  scrollIntoView() { this.scrolled++; }
  click() { this.root.dispatch('click', this); }
  get root() { return this.parent?.root ?? this; }
  focus() { this.focused = true; }
  matchesOne(selector) {
    const [, tag, rest] = /^([a-z0-9]*)(.*)$/.exec(selector);
    const parts = rest.match(/[.#][\w-]+|\[[\w-]+\]/g) ?? [];
    if (parts.join('') !== rest) throw new Error(`지원하지 않는 선택자: ${selector}`);
    return (!tag || tag === this.tag) && parts.every((part) => (part[0] === '[' ? part.slice(1, -1) in this.attrs
      : part[0] === '#' ? this.id === part.slice(1) : this.className.split(' ').includes(part.slice(1))));
  }
  matches(selector) {
    return selector.split(',').some((one) => {
      const chain = one.trim().split(/\s+/);
      if (!this.matchesOne(chain.pop())) return false;
      let node = this.parent;
      while (chain.length > 0 && node) { if (node.matchesOne(chain.at(-1))) chain.pop(); node = node.parent; }
      return chain.length === 0;
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
  querySelectorAll(selector) {
    return this.children.filter((child) => child instanceof El)
      .flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

function parseInto(root, html) {
  let node = root;
  const token = /<!doctype[^>]*>|<(script|style)( type="application\/ld\+json")?>([^]*?)<\/\1>|<\/([a-z0-9]+)>|<([a-z0-9]+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/gy;
  while (token.lastIndex < html.length) {
    const at = token.lastIndex;
    const m = token.exec(html);
    if (!m) throw new Error(`HTML을 읽지 못함: ${html.slice(at, at + 80)}`);
    const [, raw, isData, code, close, open, attrs, selfClosing, text] = m;
    if (raw) node.appendChild(new El(raw, isData ? { type: 'application/ld+json' } : {})).children.push(code);
    else if (close) {
      if (node.tag !== close) throw new Error(`닫는 태그가 맞지 않음: <${node.tag}> … </${close}>`);
      node = node.parent;
    } else if (open) {
      const found = [...attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, name, value = '']) => [name, decode(value)]);
      const child = node.appendChild(new El(open, Object.fromEntries(found)));
      if (!VOID.has(open) && !selfClosing) node = child;
    } else if (text) node.children.push(decode(text));
  }
  if (node !== root) throw new Error(`닫지 않은 태그: <${node.tag}>`);
}

/**
 * 페이지를 열고 안의 스크립트를 실행한다.
 * @param {string} html
 * @param {(path: string) => Promise<Response>} fetch
 * @param {Object} globals 스크립트에 줄 브라우저 기능(navigator 등). 기본은 클립보드가 없는 환경이다.
 */
export function openPage(html, fetch, globals = {}) {
  const document = new El('#document');
  parseInto(document, html);
  const listeners = { click: [], keydown: [], pointermove: [] };
  const dispatch = (type, target, init) => {
    let prevented = false;
    const event = { target, button: 0, ...init, preventDefault() { prevented = true; } };
    for (const listener of listeners[type]) listener(event);
    return prevented;
  };
  document.dispatch = dispatch;
  document.createElement = (tag) => new El(tag);
  document.getElementById = (id) => document.querySelectorAll('[id]').find((el) => el.id === id) ?? null;
  document.addEventListener = (type, listener) => { listeners[type].push(listener); };
  for (const script of document.querySelectorAll('script')) {
    if (script.getAttribute('type')) continue; // JSON-LD는 자료라 실행하지 않는다
    vm.runInNewContext(script.textContent, { document, fetch, AbortController, setTimeout, clearTimeout, navigator: {}, location: { hash: '' }, addEventListener() {}, ...globals });
  }
  return {
    document,
    /** @returns {Promise<boolean>} 페이지를 이동하는 기본 동작을 막았는지. 불러오기가 끝날 만큼 기다린다. */
    async click(target, init = {}) {
      const prevented = dispatch('click', target, init);
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      return prevented;
    },
    /** @returns {boolean} 기본 동작을 막았는지 */
    press: (target, key) => dispatch('keydown', target, { key }),
  };
}
