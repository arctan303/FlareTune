import { useEffect, useState } from 'react';

// 零第三方状态库依赖：本模块会被 utils.js 间接加载，而测试沙箱对未 mock 的
// zustand 导入会直接抛错。保持纯 JS 可观察 store + react 基础 hooks 即可同时满足两端。
function createSourceAvailabilityStore(initialState) {
  let state = initialState;
  const listeners = new Set();
  return {
    getState: () => state,
    setState: (partial) => {
      const nextPartial = typeof partial === 'function' ? partial(state) : partial;
      const next = { ...state, ...nextPartial };
      if (Object.keys(next).every(key => Object.is(state[key], next[key]))) return;
      const previous = state;
      state = next;
      for (const listener of [...listeners]) listener(state, previous);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// Session-local source availability. Deliberately not persisted: every fresh boot
// revalidates against the server, and cached songs never carry a multi-day grey-out.
export const sourceAvailabilityStore = createSourceAvailabilityStore({
  entries: {},
  synced: false,
  revision: 0,
  lastSyncedAt: 0,
});

const listeners = new Set();
export function subscribeSourceAvailabilityChanges(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const emitSourceAvailabilityChanged = () => {
  for (const listener of [...listeners]) listener(sourceAvailabilityStore.getState());
};

const normalizeId = (value) => {
  const id = typeof value === 'string' ? value.trim() : '';
  return id === 'loc' || id === 'r2' ? 'local' : id;
};

const songSource = (song) => {
  const explicit = typeof song?.source === 'string' ? song.source.trim() : '';
  if (explicit) return normalizeId(explicit);
  const id = String(song?.id || '').trim();
  if (id.startsWith('yt:')) return 'youtube';
  const match = id.match(/^(?:trk|art|alb)_([a-z0-9-]+)_/u);
  return match ? normalizeId(match[1]) : 'local';
};

const entryConnected = (payload) => {
  if (typeof payload?.connected === 'boolean') return payload.connected;
  if (typeof payload?.account?.connected === 'boolean') return payload.account.connected;
  return null;
};

export function normalizeSourceAvailability(payload) {
  if (!payload || typeof payload !== 'object') return 'available';
  const status = String(payload.status || 'ready');
  if (('enabled' in payload && !payload.enabled) || status === 'disabled' || status === 'source_disabled') {
    return 'source_disabled';
  }
  if (status === 'auth_expired' || payload.authExpired) return 'auth_expired';
  // 与后端对齐：外部源 status='ready' 但未连接/无凭证（connected:false、unconfigured）时，
  // 曲目服务端可用性同样是 temporarily_unavailable，而不是可点播的 available。
  if (
    status === 'error'
    || status === 'temporarily_unavailable'
    || status === 'unconfigured'
    || payload.needsReconnect
    || payload.hasCredentials === false
    || entryConnected(payload) === false
  ) {
    return 'temporarily_unavailable';
  }
  return 'available';
}

const effectiveEntryStatus = (entries, synced, id) => (
  entries[id]?.status ?? (synced ? 'source_disabled' : undefined)
);

/**
 * Applies one authoritative source status (admin mutation response or settings load).
 * Idempotent: unchanged status/epoch neither bumps revision nor notifies catalog caches.
 */
export function applySourceStatus(sourceId, payload) {
  const id = normalizeId(sourceId);
  if (!id || id === 'local') return false;
  const nextStatus = normalizeSourceAvailability(payload);
  const nextEpoch = payload?.epoch ?? null;
  const nextConnected = entryConnected(payload);
  const state = sourceAvailabilityStore.getState();
  const current = state.entries[id];
  if (current && current.status === nextStatus && (current.epoch ?? null) === nextEpoch
    && (current.connected ?? null) === nextConnected) return false;

  sourceAvailabilityStore.setState({
    entries: { ...state.entries, [id]: { status: nextStatus, epoch: nextEpoch, connected: nextConnected } },
    revision: state.revision + 1,
  });
  emitSourceAvailabilityChanged();
  return true;
}

/**
 * Applies a member-readable GET /api/sources snapshot. The endpoint omits disabled
 * external sources, so any previously known or non-local absent source reads as disabled.
 * Never notifies musicSources itself (that revision guards catalogRead requests).
 */
export function applyEnabledSourcesSnapshot(list, { startedRevision } = {}) {
  if (!Array.isArray(list)) return false;
  const state = sourceAvailabilityStore.getState();
  if (startedRevision !== undefined && state.revision !== startedRevision) return false;

  const nextEntries = {};
  for (const item of list) {
    const id = normalizeId(item?.id);
    if (!id || id === 'local') continue;
    nextEntries[id] = {
      status: normalizeSourceAvailability({ ...item, enabled: item.enabled !== false }),
      epoch: item.epoch ?? null,
      connected: entryConnected(item),
    };
  }

  const knownIds = new Set([...Object.keys(state.entries), ...Object.keys(nextEntries)]);
  let changed = !state.synced;
  for (const id of knownIds) {
    if (effectiveEntryStatus(state.entries, state.synced, id) !== effectiveEntryStatus(nextEntries, true, id)) {
      changed = true;
      break;
    }
  }
  if (!changed) {
    sourceAvailabilityStore.setState({ lastSyncedAt: Date.now() });
    return false;
  }

  sourceAvailabilityStore.setState({
    entries: nextEntries,
    synced: true,
    lastSyncedAt: Date.now(),
    revision: state.revision + 1,
  });
  emitSourceAvailabilityChanged();
  return true;
}

/**
 * Returns the live source-level status, or undefined when the source has not been
 * observed yet (callers then fall back to the song's own server availability).
 */
export function getSourceRuntimeStatus(source) {
  const id = normalizeId(source);
  if (!id || id === 'local') return 'available';
  const state = sourceAvailabilityStore.getState();
  return state.entries[id]?.status ?? (state.synced ? 'source_disabled' : undefined);
}

// 只有明确按单曲标记删除/移除的状态不随源状态复活。服务端 resolveTrackAvailability
// 同样只对 'deleted' 提前返回，temporarily_unavailable 可能来自源报错/未连接缓存期，
// 因此外部源一旦确认恢复 available，源级 temporarily_unavailable 也必须一并恢复。
const isTrackLevelTerminal = (status) => status === 'deleted' || status === 'removed';

/**
 * Merges server per-track availability with live source availability. Live source
 * state wins over source-derived statuses (including cached temporarily_unavailable),
 * but never revives an individually deleted/removed recording.
 */
export function effectiveAvailability(song) {
  if (!song) return { status: 'temporarily_unavailable', reason: null };
  const own = song.availability;
  const ownStatus = own?.status;
  if (isTrackLevelTerminal(ownStatus)) return own;

  const source = songSource(song);
  const runtime = getSourceRuntimeStatus(source);
  if (runtime === 'source_disabled') return { status: 'source_disabled', reason: 'SOURCE_DISABLED' };
  if (runtime === 'auth_expired') return { status: 'auth_expired', reason: 'SOURCE_AUTH_EXPIRED' };
  if (runtime === 'temporarily_unavailable') return { status: 'temporarily_unavailable', reason: 'SOURCE_UNAVAILABLE' };
  if (runtime === 'available' && source !== 'local') return { status: 'available', reason: null };
  return own ? own : { status: 'available', reason: null };
}

const getSourceAvailabilityRevisionSnapshot = () => sourceAvailabilityStore.getState().revision;

export function useSourceAvailabilityRevision() {
  // 以 revision 数值作为 state（React 对相同值自动 bailout），所以仅更新 lastSyncedAt
  // 不会触发重渲染；effect 内先订阅再立即同步一次，消除首次 render 到 effect 之间的订阅空窗。
  const [revision, setRevision] = useState(getSourceAvailabilityRevisionSnapshot);
  useEffect(() => {
    const syncRevision = () => {
      const next = getSourceAvailabilityRevisionSnapshot();
      setRevision(current => (Object.is(current, next) ? current : next));
    };
    const unsubscribe = sourceAvailabilityStore.subscribe(syncRevision);
    syncRevision();
    return unsubscribe;
  }, []);
  return revision;
}

export function useEffectiveAvailability(song) {
  useSourceAvailabilityRevision();
  return effectiveAvailability(song);
}

export function resetSourceAvailabilityStore() {
  sourceAvailabilityStore.setState((state) => ({
    entries: {},
    synced: false,
    revision: state.revision + 1,
    lastSyncedAt: 0,
  }));
  emitSourceAvailabilityChanged();
}
