import { diffWords } from 'diff';

const PREVIEW_MAX_LENGTH = 120;

/**
 * Build a short human-readable preview of the word-level diff between two article texts.
 * @param {string} oldText
 * @param {string} newText
 * @returns {string} e.g. "...존속기한은 [-2025-]{+2030+}년 12월 31일..."
 */
function buildPreview(oldText, newText) {
  const parts = diffWords(oldText || '', newText || '');
  const changed = parts.filter((p) => p.added || p.removed);
  if (changed.length === 0) return '';

  const segments = parts.map((p) => {
    if (p.added) return { text: p.value.trim(), open: '{+', close: '+}' };
    if (p.removed) return { text: p.value.trim(), open: '[-', close: '-]' };
    return { text: p.value, open: '', close: '' };
  });
  const rendered = segments.map(({ text, open, close }) => `${open}${text}${close}`).join('').trim();
  if (rendered.length <= PREVIEW_MAX_LENGTH) return rendered;

  // 첫 변경을 가운데 두고 자른다. 글자만 세어 자른 뒤 표시를 붙이므로 표시가 중간에 끊기지 않는다.
  const length = segments.reduce((sum, { text }) => sum + text.length, 0);
  let at = 0;
  let firstChange = null;
  for (const { text, open } of segments) {
    if (open && firstChange === null) firstChange = at;
    at += text.length;
  }
  const start = Math.max(0, firstChange - PREVIEW_MAX_LENGTH / 2);
  const end = start + PREVIEW_MAX_LENGTH;
  at = 0;
  const pieces = segments.map(({ text, open, close }) => {
    const piece = text.slice(Math.max(0, start - at), Math.max(0, end - at));
    at += text.length;
    return piece && `${open}${piece}${close}`;
  });
  return `${start > 0 ? '…' : ''}${pieces.join('')}${end < length ? '…' : ''}`;
}

/**
 * Compare two article snapshots ({ [조문번호]: { title, content } }) and summarize what changed.
 * @param {Object|undefined} previous Previous snapshot, or undefined if none was recorded yet
 * @param {Object} current Current snapshot
 * @returns {Object[]} List of { no, title, type: '신설'|'개정'|'삭제', preview, before, after };
 *   before/after are the full article texts (null when the article did not exist on that side)
 */
export function diffArticles(previous, current) {
  if (!previous) return [];

  const changes = [];
  const prevKeys = Object.keys(previous);
  const currKeys = Object.keys(current);

  for (const no of currKeys) {
    const before = previous[no];
    const after = current[no];
    if (!before) {
      changes.push({ no, title: after.title, type: '신설', preview: '', before: null, after: after.content });
    } else if (before.content !== after.content) {
      changes.push({
        no, title: after.title, type: '개정', preview: buildPreview(before.content, after.content),
        before: before.content, after: after.content,
      });
    }
  }

  for (const no of prevKeys) {
    if (!current[no]) {
      changes.push({ no, title: previous[no].title, type: '삭제', preview: '', before: previous[no].content, after: null });
    }
  }

  // Keep a stable, readable order: article number ascending (numeric-ish sort of 조문번호)
  changes.sort((a, b) => a.no.localeCompare(b.no));
  return changes;
}

/**
 * Convert a fetchOrdinanceDetail() array into a snapshot object keyed by article number.
 * @param {Object[]} articles Array of { no, title, content }
 * @returns {Object} { [no]: { title, content } }
 */
export function toSnapshot(articles) {
  const snapshot = {};
  for (const a of articles) {
    snapshot[a.no] = { title: a.title, content: a.content };
  }
  return snapshot;
}
