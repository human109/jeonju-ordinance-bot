import speeches from './speeches.json';

/** Recent 5-minute floor speeches (5분자유발언) for a member, newest first. */
export function speechesFor(fCode) {
  return speeches[fCode] || [];
}

/** Total speech count across all members, for status reporting. */
export function totalSpeeches() {
  return Object.values(speeches).reduce((sum, arr) => sum + arr.length, 0);
}
