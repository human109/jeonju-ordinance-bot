// One-off local scraper for 전주시의회 (9th term) member profiles + committee membership.
//
// council.jeonju.go.kr is unreachable from Cloudflare Workers (confirmed blocked
// for non-Korean egress IPs — see project memory `cloudflare-workers-feasibility`),
// so this seed data is fetched locally once and baked into the Worker as static
// data (src/members.json). Re-run manually after a council term change / roster
// update / committee reshuffle.
//
// Usage: node scripts/scrapeMembers.mjs > src/members.json

const BASE = 'https://council.jeonju.go.kr';
const HEADERS = { 'user-agent': 'Mozilla/5.0 (compatible; jeonju-ordinance-agent-seed-script)' };

// The 6 standing/special committee codes, discovered from the site's nav menu.
const COMMITTEES = [
  { code: 'C115', name: '의회운영위원회' },
  { code: 'C137', name: '행정위원회' },
  { code: 'C160', name: '복지환경위원회' },
  { code: 'C148', name: '문화경제위원회' },
  { code: 'C150', name: '도시건설위원회' },
  { code: 'E011', name: '예산결산특별위원회' },
];

async function fetchText(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

/**
 * Parse a committee page's `<div id="member">` roster block.
 * Each card is: <dt>name</dt><dd>role (e.g. "행정위원회 위원장" or "의원")</dd>
 * <dd>district (letter form, e.g. "카선거구")</dd><dd>party</dd> plus an
 * f_code link to the member's own profile page.
 */
function parseCommitteeRoster(html, committeeName) {
  const memberSection = html.match(/<div id="member">[\s\S]*?(?=<div id="(?!member)|<\/body>)/);
  const scope = memberSection ? memberSection[0] : html;

  const cardRe = /<dt>([^<]+)<\/dt>\s*<dd>([^<]*)<\/dd>\s*<dd>([^<]*)<\/dd>\s*<dd>([^<]*)<\/dd>\s*<\/dl>\s*<div class="btn_wrap">\s*<a href="[^"]*f_code=(\d+)"/g;
  const results = [];
  let m;
  while ((m = cardRe.exec(scope)) !== null) {
    const [, name, roleRaw, districtLetter, party, fCode] = m;
    const role = roleRaw.replace(/&nbsp;/g, ' ').replace(committeeName, '').trim() || '위원';
    results.push({ fCode, name: name.trim(), role, districtLetter: districtLetter.trim(), party: party.trim() });
  }
  return results;
}

function decodeEntities(str) {
  return str.replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractField(html, label) {
  const re = new RegExp(`<em[^>]*>${label}</em>\\s*<span>([^<]*)</span>`);
  const m = html.match(re);
  return m ? decodeEntities(m[1]) : '';
}

/** Individual profile page: position (의장/부의장/의원), full district (동 list), name+hanja, party. */
async function scrapeProfile(fCode) {
  const url = `${BASE}/source/member/main/main.html?f_code=${fCode}`;
  const html = await fetchText(url);
  const rawName = extractField(html, '성명'); // e.g. "양영환(梁榮換)"
  const hanjaMatch = rawName.match(/^([^(]+)\(([^)]+)\)$/);
  return {
    name: hanjaMatch ? hanjaMatch[1] : rawName,
    party: extractField(html, '정당'),
    position: extractField(html, '직위') || '의원',
    nameHanja: hanjaMatch ? hanjaMatch[2] : '',
    districtFull: extractField(html, '선거구'),
    profileUrl: url,
  };
}

/**
 * Full-council quick-jump nav embedded on committee pages lists every member
 * (title="새창열림" links), independent of that committee's own roster. Used
 * as a completeness cross-check: members with no standing-committee seat
 * (e.g. the 의장/Speaker, by convention) are in this list but absent from
 * every parseCommitteeRoster() result.
 */
function extractFullRosterFCodes(html) {
  const codes = new Set();
  const re = /f_code=(\d+)"[^>]*title="새창열림"/g;
  let m;
  while ((m = re.exec(html)) !== null) codes.add(m[1]);
  return codes;
}

async function main() {
  console.error('[scrapeMembers] Fetching committee rosters...');
  const byMember = new Map(); // fCode -> { name, party, districtLetter, committees: [{name, role}] }
  let fullRosterHtml = '';

  for (const { code, name: committeeName } of COMMITTEES) {
    const html = await fetchText(`${BASE}/source/committee/main/main.html?com_code=${code}`);
    if (code === COMMITTEES[0].code) fullRosterHtml = html;
    const roster = parseCommitteeRoster(html, committeeName);
    console.error(`[scrapeMembers]   ${committeeName} (${code}): ${roster.length} members`);
    for (const r of roster) {
      if (!byMember.has(r.fCode)) {
        byMember.set(r.fCode, {
          fCode: r.fCode,
          name: r.name,
          party: r.party,
          districtLetter: r.districtLetter,
          committees: [],
        });
      }
      byMember.get(r.fCode).committees.push({ name: committeeName, role: r.role });
    }
    await new Promise((res) => setTimeout(res, 300));
  }

  // Cross-check against the full-council roster nav: members with no standing
  // committee seat (e.g. the Speaker) would otherwise be silently dropped.
  const allFCodes = extractFullRosterFCodes(fullRosterHtml);
  const missing = [...allFCodes].filter((fc) => !byMember.has(fc));
  if (missing.length > 0) {
    console.error(`[scrapeMembers] ${missing.length} member(s) have no standing-committee seat; fetching profile only: ${missing.join(', ')}`);
    for (const fCode of missing) {
      byMember.set(fCode, { fCode, name: '', party: '', districtLetter: '', committees: [] });
    }
  }

  console.error(`[scrapeMembers] ${byMember.size} unique members found. Fetching individual profiles...`);

  const members = [];
  for (const base of byMember.values()) {
    try {
      const profile = await scrapeProfile(base.fCode);
      members.push({ ...base, ...profile });
      console.error(`[scrapeMembers] ✓ ${base.name} (${base.fCode}) — ${profile.position}`);
    } catch (err) {
      members.push(base);
      console.error(`[scrapeMembers] ✗ ${base.name} (${base.fCode}): ${err.message} (kept committee data only)`);
    }
    await new Promise((res) => setTimeout(res, 300));
  }

  members.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  process.stdout.write(JSON.stringify(members, null, 2));
  console.error(`[scrapeMembers] Done. ${members.length} members.`);
}

main().catch((err) => {
  console.error('[scrapeMembers] Fatal:', err);
  process.exit(1);
});
