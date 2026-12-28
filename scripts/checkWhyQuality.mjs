// worker/src/why.json 요약 문장의 품질을 자동 점검한다 (ARCHITECTURE.md 2.7). 파일을 고치지 않고 네트워크도 쓰지 않는다.
// 인용이 원문과 같은지는 scripts/reviewWhy.mjs가 본다. 여기서는 "문장이 인용보다 더 말하지 않는지"와 "인용이 잘리지 않았는지"를 본다.
// 사용: node scripts/checkWhyQuality.mjs [--since=YYYY-MM-DD]   경고가 있어도 점검이 끝나면 종료 코드는 0이다.
//
// 경고 유형
//   숫자  문장의 숫자(연도, 날짜, 금액, 비율, 조항 번호 포함)가 그 문장에 붙은 인용들 안에 없다
//   단위  같은 숫자가 인용에 있지만 다른 단위로만 나온다 (예: 문장은 5명, 인용은 5년)
//   법령  문장의 법령명(…법, …법률, 시행령, 시행규칙)이 인용들 안에 없다
//   잘림  인용이 어절·괄호·조사·관형어 중간에서 시작하거나 끝난다, 또는 지나치게 짧다
//   표기  문장이 "100분의 X"를 쓰거나 네 자리 이상 수에 쉼표가 없다
//
// 오탐을 줄이는 규칙
//   1. 천 단위 쉼표는 지우고 비교한다. 만·억·천 단위는 값으로 바꾼다 (5천만 = 5,000만 = 50,000,000).
//      말로 "13억 9000"처럼 만을 줄인 것은 13억 9,000만으로 본다.
//   2. "100분의 X", "X퍼센트", "X프로"는 X%와 같다.
//   3. 인용의 한글 수사는 숫자로도 본다 (네 차례 = 4차례, 오천만 원 = 5,000만 원). 문장의 한글 수사는 점검하지 않는다.
//   4. 인용의 두 자리 연도(26년)는 2026년으로도 본다. 올해·지난해·내년 등은 그 발언이 나온 회의의 연도로 계산한다.
//   5. 안건명·조례명에 있는 숫자와 법령명은 근거 없이 써도 된다.
//   6. 단위는 명=인, 개소=곳=군데=개, 회=차례=번, 세=살, 개월=달처럼 같은 뜻을 묶는다. 어느 한쪽 단위를 모르면 숫자만 비교한다.
//   7. 법령명은 띄어쓰기, 가운뎃점, 낫표를 무시하고 비교한다. 방법, 입법, 상위법, 관련법 같은 일반 명사는 법령명이 아니다.
//   8. 쉼표 점검에서 연도(2026년, 2026-10-26)와 이름에 든 연도('2050 탄소중립…')는 뺀다.
//   9. 인용이 연결어미(-고, -며, -므로, -는데, -도록 등)로 끝나면 절이 끝난 것으로 보아 경고하지 않는다.
//      "예, 그렇습니다"처럼 종결어미로 끝나는 짧은 답변도 완결된 말이다. "예."처럼 5자가 안 되면 경고한다.
//  10. 회의록에서 발언 자체가 말줄임표(······)로 끊긴 곳까지 옮겼거나 물음표로 끝나면 더 넓힐 수 없으므로 잘린 것으로 보지 않는다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from './reviewWhy.mjs';

const SMALL = { 천: 1e3, 백: 1e2 };
const BIG = { 조: 1e12, 억: 1e8, 만: 1e4 };
const UNITS = [
  ['%', /^%/], ['개월', /^(개월|달)/], ['년', /^(개년|년)/], ['월', /^월/], ['일', /^일/], ['명', /^(명|인(?!상|하|센))/], ['세', /^(세(?![대우울])|살)/],
  ['원', /^원/], ['회', /^(회|차례|번)/], ['조', /^조/], ['항', /^항/], ['호', /^호/], ['개', /^(개소|곳|군데|개)/], ['대', /^대/], ['시간', /^시간/],
];
const unitOf = (rest) => UNITS.find(([, pattern]) => pattern.test(rest.replace(/^여?\s*/, '')))?.[0] ?? null;

const HANGUL_DIGIT = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const NATIVE = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 스무: 20 };
const COUNTER = '(?=\\s*(?:%|퍼센트|프로|개월|개년|개소|개|년|월|일|명|인|세|살|원|회|차례|번|곳|군데|달|분|가지|배|배수|시간|대|건))';

/** 한글 수사(오천만, 이십)를 값으로 바꾼다. */
function hangulValue(word) {
  let [total, section, digit] = [0, 0, 0];
  for (const ch of word) {
    if (HANGUL_DIGIT[ch]) digit = HANGUL_DIGIT[ch];
    else if (BIG[ch]) { total += (section + digit || 1) * BIG[ch]; section = 0; digit = 0; } else { section += (digit || 1) * (ch === '십' ? 10 : SMALL[ch]); digit = 0; }
  }
  return total + section + digit;
}

const normalize = (text) => text.replace(/(\d),(?=\d{3})/g, '$1').replace(/퍼센트|프로(?![가-힣])/g, '%')
  .replace(/100\s*분의\s*(\d+(?:\.\d+)?)/g, '$1%');

/** 글에 있는 숫자를 { value, unit, raw }로 뽑는다. */
export function numbersIn(text, { hangul = false } = {}) {
  let source = normalize(text);
  if (hangul) {
    source = source.replace(new RegExp(`(?<![가-힣\\d])[일이삼사오육칠팔구십백천만억]*[십백천만억]${COUNTER}`, 'g'), (m) => String(hangulValue(m)))
      .replace(new RegExp(`(?<![가-힣\\d])(${Object.keys(NATIVE).join('|')})${COUNTER}`, 'g'), (m) => String(NATIVE[m]));
  }
  const found = [];
  const piece = /\s*(\d+(?:\.\d+)?)(?:\s*([천백]))?(?:\s*(만|억|조(?=\s*(?:\d+억|원))))?/y;
  for (let i = 0; i < source.length;) {
    if (!/\d/.test(source[i])) { i += 1; continue; }
    let [total, section, scale, end] = [0, 0, Infinity, i];
    for (;;) {
      piece.lastIndex = end;
      const m = piece.exec(source);
      if (!m) break;
      const size = (SMALL[m[2]] ?? 1) * (BIG[m[3]] ?? 1);
      if (size >= scale) break;
      section += Number(m[1]) * (SMALL[m[2]] ?? 1);
      if (m[3]) { total += section * BIG[m[3]]; section = 0; }
      scale = size;
      end = piece.lastIndex;
      if (size === 1) {
        if (total > 0 && total % 1e8 === 0 && section >= 1000 && section < 1e4) section *= BIG.만;
        break;
      }
    }
    found.push({ value: Math.round((total + section) * 1e6) / 1e6, unit: unitOf(source.slice(end)), raw: source.slice(i, end + 3).trim() });
    i = end;
  }
  return found;
}

const RELATIVE_YEARS = [[/재작년/, -2], [/지난해|작년|전년/, -1], [/올해|금년|올 /, 0], [/내년|명년/, 1], [/내후년/, 2]];

/** 인용이 뒷받침하는 숫자. 두 자리 연도와 상대 연도를 네 자리 연도로 더한다. */
function supportedNumbers(quote, meetingYear) {
  const numbers = numbersIn(quote, { hangul: true });
  for (const { value, unit } of [...numbers]) if (unit === '년' && value >= 10 && value < 100) numbers.push({ value: 2000 + value, unit });
  if (meetingYear) for (const [pattern, offset] of RELATIVE_YEARS) if (pattern.test(quote)) numbers.push({ value: meetingYear + offset, unit: '년' });
  return numbers;
}

const squash = (text) => text.replace(/[\s·ㆍ・「」『』"'“”‘’]/g, '');
const GENERIC_LAW = /(방|입|불|위|기|편|해|적|합|문|용|준|사|수|비|산|공|화|요|어|상위|현행|관련|관계|개별|모|근거|해당|일반|특별|같은|이|그|두|새|동|각|타)법$/;
const JOSA = '(?:은|는|이|가|을|를|의|에|에서|에는|으로|로|과|와|도|상|인|만|이나|이라|이라고|에도|처럼|보다|부터|까지)?(?![가-힣])';

/** 글에 있는 법령명. 띄어 쓴 이름은 마지막 어절만 잡히므로 "…에 관한 법률"은 앞의 두 어절까지 함께 본다. */
export function lawsIn(text) {
  const names = [...text.matchAll(/「([^」]+)」/g)].map((m) => m[1]).filter((name) => /법|시행/.test(name));
  for (const m of text.matchAll(new RegExp(`((?:[가-힣·]+ ){0,2}에 관한 |(?:[가-힣·]+ ){1,2}관한 )?([가-힣·]*?(?:특별법|법률|법))${JOSA}`, 'g'))) {
    const word = m[2];
    if (word === '법' || GENERIC_LAW.test(word)) continue;
    if (/법률$/.test(word) && !m[1]) continue;
    names.push(`${m[1] ?? ''}${word}`);
  }
  for (const m of text.matchAll(/시행령|시행규칙/g)) names.push(m[0]);
  return [...new Set(names.map(squash))];
}

const FINAL = /(다|요|까|죠|지|네|해라|하라|음|함|됨|임|냐|[는은인던한닌]가|어|야|돼)[.?!]*$/;
const CONNECTIVE = /(고|며|면서|므로|는데|은데|인데|건데|한데|던데|도록|고자|써|지만|나|니|니까|여|아서|어서|해서|라서|서|려고|면|거든요|만큼|마는|대로|따라|위해|위하여|통해|대해|인해|때문에|든지|는지|은지|건지|할지|되|해)$/;
const DANGLING = /(을|를|의|과|와|에|에서|에게|은|는|던|할|될|한|된|하는|되는|있는|없는|등|및|또는|그리고|이|께서|부터|까지|으로의)$/;

/** 잘린 인용으로 보이는 이유. source는 그 회의록 전체다. */
export function truncationOf(quote, source = '') {
  const reasons = [];
  const at = source.indexOf(quote);
  if (at > 0 && /[가-힣\d]/.test(source[at - 1]) && /^[가-힣\d]/.test(quote)) reasons.push('어절 중간에서 시작함');
  const midWord = at >= 0 && /[가-힣\d]$/.test(quote) && /[가-힣\d]/.test(source[at + quote.length] ?? '');
  if (midWord) reasons.push(`어절 중간에서 끊김("${quote.slice(-4)}|${source.substr(at + quote.length, 4)}")`);
  for (const [open, close] of ['()', '「」', '『』', '[]', '“”', '‘’']) if (quote.split(open).length !== quote.split(close).length) reasons.push(`괄호·따옴표 안 닫힘(${open}${close})`);
  if ((quote.match(/"/g) ?? []).length % 2) reasons.push('괄호·따옴표 안 닫힘("")');
  const brokenOff = /[·…]{2,}[.?]?$/.test(quote) || (at >= 0 && /^\s*[·…]{2,}/.test(source.slice(at + quote.length)));
  const body = quote.trim().replace(/["”’)」]+$/, '');
  if (!midWord && !brokenOff && !/\?$/.test(body) && (/(에서|께서|그리고)$/.test(body) || (!FINAL.test(body) && !CONNECTIVE.test(body)))) reasons.push(DANGLING.test(body) ? `조사·관형어로 끝남("${body.slice(-6)}")` : `서술어 없이 끝남("${body.slice(-6)}")`);
  if (quote.replace(/[\s.,?!]/g, '').length < 5) reasons.push('지나치게 짧음');
  return reasons;
}

/** 문장 하나의 경고. yearOf(hfile)은 회의가 열린 해, minutesOf(hfile)은 회의록 원문이다. */
export function checkLine({ text, evidence }, { title = '', yearOf = () => null, minutesOf = () => '' } = {}) {
  const warnings = [];
  const add = (type, reason) => warnings.push({ type, reason });
  const supported = [...evidence.flatMap(({ quote, hfile }) => supportedNumbers(quote, yearOf(hfile))), ...numbersIn(title)];
  for (const { value, unit, raw } of numbersIn(text)) {
    const same = supported.filter((n) => n.value === value);
    if (same.length === 0) add('숫자', `"${raw}"이(가) 인용에 없음`);
    else if (unit && same.every((n) => n.unit && n.unit !== unit)) add('단위', `"${raw}"이(가) 인용에는 다른 단위(${same.map((n) => n.unit).join(', ')})로만 나옴`);
  }
  const quoted = squash([title, ...evidence.map((e) => e.quote)].join('\n'));
  for (const name of lawsIn(text)) if (!quoted.includes(name)) add('법령', `"${name}"이(가) 인용에 없음`);
  for (const { quote, hfile } of evidence) for (const reason of truncationOf(quote, minutesOf(hfile) ?? '')) add('잘림', `${reason} - "${quote}"`);
  if (/100\s*분의/.test(text)) add('표기', '"100분의 X"는 "X%"로 쓴다');
  for (const m of text.matchAll(/(?<![\d,.])\d{4,}(?!\d|년|\s*~|[-.]\d)/g)) if (!/^(19|20)\d\d$/.test(m[0]) || !/^ (?!명|원|개|건)/.test(text.slice(m.index + 4))) add('표기', `"${m[0]}"에 천 단위 쉼표가 없음`);
  return warnings;
}

/** 모든 요약의 경고를 { date, title, text, type, reason }으로 준다. */
export function checkQuality(summaries, { yearOf, minutesOf } = {}) {
  return summaries.flatMap(({ date, title, proposal, review }) => [...proposal, ...review]
    .flatMap((line) => checkLine(line, { title, yearOf, minutesOf }).map((warning) => ({ date, title, text: line.text, ...warning }))));
}

async function main() {
  const since = process.argv.find((arg) => arg.startsWith('--since='))?.slice(8) ?? '';
  const { summaries, minutesOf } = await load();
  const targets = summaries.filter(({ date }) => date >= since);
  const yearOf = (hfile) => Number(/^date: "?(\d{4})/m.exec(minutesOf(hfile) ?? '')?.[1]) || null;
  const warnings = checkQuality(targets, { yearOf, minutesOf });
  for (const { date, title, text, type, reason } of warnings) console.log(`[${type}] ${date} ${title}\n  문장: ${text}\n  사유: ${reason}`);
  const count = (type) => warnings.filter((w) => w.type === type).length;
  const items = new Set(warnings.map(({ date, title }) => `${date} ${title}`)).size;
  console.log(`\n점검 ${targets.length}건, 경고 ${warnings.length}개 (안건 ${items}건): ${['숫자', '단위', '법령', '잘림', '표기'].map((type) => `${type} ${count(type)}`).join(', ')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
