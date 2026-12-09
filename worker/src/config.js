// Watch list, ported from the legacy bot's config.json.
// Same field meanings: { name, org, sborg?, query?, knd?, display?, chatIds? }
export default {
  watchList: [
    {
      name: '전북특별자치도 전체 조례',
      org: '6540000',
      knd: '30001',
      display: 50,
    },
    {
      name: '전주시 전체 조례',
      org: '6540000',
      query: '전주시',
      knd: '30001',
      display: 50,
    },
  ],
};
