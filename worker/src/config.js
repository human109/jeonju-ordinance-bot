// Watch list, ported from the legacy bot's config.json.
// Same field meanings: { name, region?, org, orgName?, sborg?, query?, knd?, display?, chatIds?, optIn? }
// `name`은 저장된 상태와 구독의 키이므로 바꾸지 말 것 (바꾸면 새 항목으로 취급된다).
// `region`은 `/subscribe 창원`처럼 지역 이름으로 구독할 때 쓴다.
// `optIn: true`인 항목은 기본 수신자(TELEGRAM_CHAT_ID)에게 보내지 않고, 직접 구독한 사람에게만 보낸다.
// `orgName`: 지자체기관명이 이 값과 같은 조례만 다룬다. `org`(도 코드)만으로는 관할 시군 조례까지 오므로 도 항목에 꼭 둔다.

// 텔레그램 봇의 사용자 이름(@ 없이). 넣으면 소개와 최근 변경 페이지에 "텔레그램으로 알림 받기" 버튼(t.me 링크)이 나온다.
// 비어 있으면 버튼을 숨긴다. 봇을 일반에 공개하기로 정한 뒤에 채울 것.
export const TELEGRAM_BOT_NAME = 'jjOrdiance_bot';

// 이 서비스의 정식 주소(끝의 / 없이). canonical, 공유 카드, sitemap.xml에 쓴다. 다른 도메인으로 옮기면 바꿀 것.
export const SITE_URL = 'https://jeonju-ordinance-agent.human109.workers.dev';

export default {
  watchList: [
    {
      name: '전북특별자치도 전체 조례',
      region: '전북',
      org: '6540000',
      orgName: '전북특별자치도',
      knd: '30001',
      display: 50,
    },
    {
      name: '전주시 전체 조례',
      region: '전주',
      org: '6540000',
      sborg: '4641000', // 조례명 검색(query)은 이름에 '전주시'가 없는 조례를 놓친다
      knd: '30001',
      display: 50,
    },
    {
      name: '경상남도 전체 조례',
      region: '경남',
      org: '6480000',
      orgName: '경상남도',
      knd: '30001',
      display: 50,
      optIn: true,
    },
    {
      name: '창원시 전체 조례',
      region: '창원',
      org: '6480000',
      sborg: '5670000',
      knd: '30001',
      display: 50,
      optIn: true,
    },
    // 새 지역은 맨 뒤에 넣는다. `/subscribe 번호`의 번호가 이 순서다. /recent에 보이려면 regions.js에도 추가한다.
    {
      name: '완주군 전체 조례',
      region: '완주',
      org: '6540000',
      sborg: '4721000',
      knd: '30001',
      display: 50,
      optIn: true,
    },
  ],
};
