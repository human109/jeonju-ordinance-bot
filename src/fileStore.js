import { loadState, saveState } from './store.js';

const META_KEY = '__meta';

/**
 * runMonitor()용 JSON 파일 저장소.
 *
 * state.json: { [itemKey]: { [일련번호]: "공포일자-공포번호" }, __meta: {
 *   baselines:  { [itemKey]: { at, scope } },
 *   identities: { [itemKey]: { [일련번호]: { ordinId, nameKey } } },
 *   deliveries: { '["chatId","조례키","공포일자-공포번호"]': 발송시각 },
 *   progress:   { [itemKey]: monitorCore.js의 newProgress() 참고 },
 *   rotation:   다음 실행에서 먼저 점검할 항목 번호 } }
 * articles_state.json: { [일련번호]: { [조문번호]: { title, content } } }
 */
export async function openFileStore(statePath, articlesPath) {
  const state = (await loadState(statePath)) || {};
  const articles = (await loadState(articlesPath)) || {};
  const meta = (state[META_KEY] ??= {});
  meta.baselines ??= {};
  meta.identities ??= {};
  meta.deliveries ??= {};
  meta.progress ??= {};
  let stateDirty = false;
  let articlesDirty = false;

  const deliveryKey = (...parts) => JSON.stringify(parts);

  return {
    getBaseline: (itemKey) => meta.baselines[itemKey] ?? null,
    setBaseline(itemKey, baseline) {
      state[itemKey] ??= {};
      meta.baselines[itemKey] = baseline;
      stateDirty = true;
    },
    getRecords(itemKey) {
      const identities = meta.identities[itemKey] || {};
      return new Map(Object.entries(state[itemKey] || {}).map(([serial, promKey]) => [
        serial, { serial, promKey, ordinId: '', nameKey: '', ...identities[serial] },
      ]));
    },
    putRecords(itemKey, records) {
      if (records.length === 0) return;
      const tracked = (state[itemKey] ??= {});
      const identities = (meta.identities[itemKey] ??= {});
      for (const { serial, promKey, ordinId, nameKey } of records) {
        tracked[serial] = promKey;
        identities[serial] = { ordinId, nameKey };
      }
      stateDirty = true;
    },
    getSnapshot: (serial) => articles[serial],
    getSnapshotIds: () => new Set(Object.keys(articles)),
    putSnapshot(serial, snapshot) {
      articles[serial] = snapshot;
      articlesDirty = true;
    },
    deleteSnapshot(serial) {
      delete articles[serial];
      articlesDirty = true;
    },
    hasDelivery: (...parts) => deliveryKey(...parts) in meta.deliveries,
    addDelivery(chatId, ordinanceKey, promKey, at) {
      meta.deliveries[deliveryKey(chatId, ordinanceKey, promKey)] = at;
      stateDirty = true;
    },
    pruneDeliveries(before) {
      for (const [key, at] of Object.entries(meta.deliveries)) {
        if (at < before) {
          delete meta.deliveries[key];
          stateDirty = true;
        }
      }
    },
    getProgress: (itemKey) => structuredClone(meta.progress[itemKey] ?? null),
    setProgress(itemKey, progress) {
      meta.progress[itemKey] = structuredClone(progress);
      stateDirty = true;
    },
    getRotation: () => meta.rotation ?? 0,
    setRotation(index) {
      meta.rotation = index;
      stateDirty = true;
    },
    // 조문을 먼저 쓴다: 그 사이에 죽으면 다음 실행이 변경을 다시 감지하고, 발송 이력이 중복을 막는다.
    async flush() {
      if (articlesDirty) {
        await saveState(articles, articlesPath);
        articlesDirty = false;
      }
      if (stateDirty) {
        await saveState(state, statePath);
        stateDirty = false;
      }
    },
  };
}
