import members from './members.json';

/**
 * Look up members by name (exact/substring) or district (substring match
 * against the full 동 list, e.g. "우아" matches "우아1동, 우아2동, 호성동").
 * @param {string} term
 * @returns {Object[]}
 */
export function findMembers(term) {
  const q = (term || '').trim();
  if (!q) return [];
  const byName = members.filter((m) => m.name.includes(q));
  if (byName.length > 0) return byName;
  return members.filter((m) => (m.districtFull || '').includes(q));
}

export function allMembers() {
  return members;
}
