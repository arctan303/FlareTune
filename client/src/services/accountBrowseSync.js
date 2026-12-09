import { getApiBaseUrl } from './apiBase.js';
import { authenticatedFetch } from './authenticatedFetch.js';
import { quotaRetryAt } from './d1Quota.js';

const CHECK_INTERVAL_MS = 7 * 60_000;
export const CATALOG_REVISION_EVENT = 'flaretune:catalog-revision-changed';

function storageKey(base, subject, kind) {
  return `flaretune:browsing:v1:${JSON.stringify([base, subject, kind])}`;
}

export function readBrowseSnapshot(base, subject, kind) {
  if (!subject) return null;
  try { return JSON.parse(globalThis.localStorage?.getItem(storageKey(base, subject, kind)) ?? 'null'); }
  catch { return null; }
}

export function writeBrowseSnapshot(base, subject, kind, value) {
  if (!subject) return;
  try { globalThis.localStorage?.setItem(storageKey(base, subject, kind), JSON.stringify(value)); }
  catch { /* The in-memory view also works when storage is unavailable. */ }
}

export function clearBrowseSnapshot(base, subject, kind) {
  if (!subject) return;
  try { globalThis.localStorage?.removeItem(storageKey(base, subject, kind)); }
  catch { /* Storage may be disabled. */ }
}

export function currentCatalogRevision(base, subject) {
  return readBrowseSnapshot(base, subject, 'revisions')?.catalogRevision ?? null;
}

function publishCatalogRevision(base, subject, revision, changed) {
  globalThis.window?.dispatchEvent(new CustomEvent(CATALOG_REVISION_EVENT, { detail: { base, subject, revision, changed } }));
}

export function createBrowseSync({ subject, base = getApiBaseUrl(), now = Date.now,
  read = async () => {
    const response = await authenticatedFetch(`${base}/api/account/sync-state`, {
      credentials: 'include', cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
      headers: { 'X-FlareTune-Expected-Account': subject },
    });
    if (!response.ok) throw new Error('Could not check browsing revisions');
    const body = await response.json();
    return body?.ok === true ? body.data : null;
  },
  openSnapshot = () => readBrowseSnapshot(base, subject, 'revisions'),
  saveSnapshot = value => writeBrowseSnapshot(base, subject, 'revisions', value),
  refreshLibrary,
  catalogChanged = revision => publishCatalogRevision(base, subject, revision, true),
  onPlaybackCheckpoint = () => {},
  isCurrent = () => true,
} = {}) {
  let previous = openSnapshot() ?? {};
  let nextCheckAt = Number.isSafeInteger(previous.checkedAt) && previous.checkedAt <= now()
    ? previous.checkedAt + CHECK_INTERVAL_MS : 0;
  let pending = null;
  return function check() {
    if (pending) return pending;
    const checkedAt = now();
    if (!subject || !isCurrent() || checkedAt < Math.max(nextCheckAt, quotaRetryAt(base, checkedAt))) return Promise.resolve();
    nextCheckAt = checkedAt + CHECK_INTERVAL_MS;
    pending = Promise.resolve().then(() => isCurrent() ? read() : null).then(async next => {
      if (!isCurrent() || ![next?.catalogRevision, next?.libraryRevision].every(value => Number.isSafeInteger(value) && value >= 0)) return;
      if (Object.hasOwn(next, 'playbackCheckpoint')) {
        onPlaybackCheckpoint(next.playbackCheckpoint ?? null);
      }
      const catalogWasKnown = Number.isSafeInteger(previous.catalogRevision);
      const catalogNeedsRefresh = catalogWasKnown && next.catalogRevision !== previous.catalogRevision;
      previous = { ...previous, catalogRevision: next.catalogRevision };
      saveSnapshot(previous);
      if (catalogNeedsRefresh) catalogChanged(next.catalogRevision);
      else publishCatalogRevision(base, subject, next.catalogRevision, false);
      if (next.libraryRevision === previous.libraryRevision) {
        previous = { ...previous, checkedAt };
        saveSnapshot(previous);
        return;
      }
      const refreshed = await refreshLibrary?.({ revision: next.libraryRevision });
      if (refreshed !== false && isCurrent()) {
        previous = { ...previous, libraryRevision: next.libraryRevision, checkedAt };
        saveSnapshot(previous);
      }
    }).catch(() => {}).finally(() => { pending = null; });
    return pending;
  };
}
