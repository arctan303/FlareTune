import { useMusicSourcesRevision } from './useMusicSourcesRevision.js';
import { getMusicSourcesRevision, subscribeMusicSources } from '../services/musicSources.js';
import { canonicalArtist, isExternalEntity } from '../utils/musicSource.js';
import React from 'react';
import { readCatalog } from '../services/catalogRead.js';
import { getApiBaseUrl } from '../services/apiBase.js';
import { AUTH_SESSION_INVALIDATED_EVENT, AUTH_SESSION_UPDATED_EVENT } from '../authNavigation.js';
import { useUIStore } from '../store/useUIStore.js';
import { CATALOG_REVISION_EVENT, currentCatalogRevision, readBrowseSnapshot, writeBrowseSnapshot, clearBrowseSnapshot } from '../services/accountBrowseSync.js';

const CACHE_TTL_MS = 5 * 60_000;
const SEARCH_CACHE_TTL_MS = 15 * 60_000;
const CACHE_LIMIT = 40;
const pageCache = new Map();
const persistentScopes = new Map();
function trackPersistentScope(base, accountId) {
  persistentScopes.set(JSON.stringify([base, accountId]), [base, accountId]);
}
function clearCatalogSnapshots() {
  pageCache.clear();
  const session = useUIStore.getState?.()?.authSession;
  const activeAccount = session?.authenticated && session.user?.accountId;
  if (activeAccount) trackPersistentScope(getApiBaseUrl(), activeAccount);
  for (const [base, accountId] of persistentScopes.values()) clearBrowseSnapshot(base, accountId, 'catalog-pages');
  persistentScopes.clear();
}
const unsubscribeSources = subscribeMusicSources(clearCatalogSnapshots);
import.meta.hot?.dispose(unsubscribeSources);
const emptyPage = (status) => ({ items: [], status, hasMore: false, total: status === 'idle' ? 0 : null });

function cachedPage(key) {
  const [base, , query, , , , , accountId] = JSON.parse(key);
  let entry = pageCache.get(key);
  if (!entry && !query && accountId) {
    entry = readBrowseSnapshot(base, accountId, 'catalog-pages')?.[key];
    if (entry) trackPersistentScope(base, accountId);
  }
  if (!entry) return null;
  const revision = query ? null : currentCatalogRevision(base, accountId);
  const fresh = Number.isSafeInteger(revision) && Number.isSafeInteger(entry.revision)
    ? entry.revision === revision
    : Date.now() - entry.savedAt < (query ? SEARCH_CACHE_TTL_MS : CACHE_TTL_MS);
  return { page: entry.page, fresh };
}

export function invalidateCatalogSearch(query, language, source) {
  const normalizedSource = source === undefined ? undefined : (source && source !== 'all' ? source : '');
  for (const key of pageCache.keys()) {
    const [base, , cachedQuery, cachedLanguage, , , , , cachedSource = ''] = JSON.parse(key);
    if (base === getApiBaseUrl()
      && cachedQuery === query.trim()
      && cachedLanguage === language
      && (normalizedSource === undefined || cachedSource === normalizedSource)) {
      pageCache.delete(key);
    }
  }
}

export function invalidateArtistCatalog() {
  for (const key of pageCache.keys()) {
    const [base, type] = JSON.parse(key);
    if (base === getApiBaseUrl() && type === 'artists') pageCache.delete(key);
  }
}

function rememberPage(key, page, revision) {
  const entry = { page, revision, savedAt: Date.now() };
  pageCache.delete(key);
  pageCache.set(key, entry);
  if (pageCache.size > CACHE_LIMIT) pageCache.delete(pageCache.keys().next().value);
  const [base, , query, , , , , accountId] = JSON.parse(key);
  if (query || !accountId) return;
  trackPersistentScope(base, accountId);
  const pages = Object.entries(readBrowseSnapshot(base, accountId, 'catalog-pages') ?? {})
    .filter(([existing]) => existing !== key).slice(-11);
  writeBrowseSnapshot(base, accountId, 'catalog-pages', Object.fromEntries([...pages, [key, entry]]));
}

function mergeArtistPages(previous, next) {
  const byId = new Map();
  const items = [];
  const artworkQuality = url => /^\/media\/(?:artist-photos\/|covers\/[a-f0-9]{16}\.)/u.test(url) ? 2 : Number(Boolean(url));
  for (const member of [...previous, ...next]) {
    const artist = canonicalArtist(member);
    if (!artist.id || !byId.has(artist.id)) {
      if (artist.id) byId.set(artist.id, items.length);
      items.push(artist);
      continue;
    }
    const index = byId.get(artist.id);
    const current = items[index];
    const cover = artist.photoUrl || artist.coverUrl;
    if (artworkQuality(cover) > artworkQuality(current.photoUrl || current.coverUrl)) {
      items[index] = { ...current, photoUrl: artist.photoUrl, coverUrl: artist.coverUrl,
        thumbnailUrl: current.thumbnailUrl || artist.thumbnailUrl };
    } else if (!current.thumbnailUrl && artist.thumbnailUrl) items[index] = { ...current, thumbnailUrl: artist.thumbnailUrl };
  }
  return items;
}

if (typeof window !== 'undefined') {
  const clearPageCache = () => pageCache.clear();
  const clearOnRevision = event => { if (event.detail?.changed) clearPageCache(); };
  window.addEventListener(CATALOG_REVISION_EVENT, clearOnRevision);
  window.addEventListener(AUTH_SESSION_INVALIDATED_EVENT, clearPageCache);
  window.addEventListener(AUTH_SESSION_UPDATED_EVENT, clearPageCache);
  window.addEventListener('flaretune:catalog-song-updated', clearCatalogSnapshots);
  import.meta.hot?.dispose(() => {
    window.removeEventListener(CATALOG_REVISION_EVENT, clearOnRevision);
    window.removeEventListener(AUTH_SESSION_INVALIDATED_EVENT, clearPageCache);
    window.removeEventListener(AUTH_SESSION_UPDATED_EVENT, clearPageCache);
    window.removeEventListener('flaretune:catalog-song-updated', clearCatalogSnapshots);
  });
}

export function useCatalogPage(type, { query = '', language = '', artist = '', sort = '', source = '', limit = 20, enabled = true, allowAll = false, retainWhileDisabled = false, refreshKey = 0, recoverable = false } = {}) {
  const sourceRevision = useMusicSourcesRevision();
  const accountId = useUIStore(state => state.authSession?.authenticated ? state.authSession.user?.accountId : null);
  const base = getApiBaseUrl();
  const browsing = !query.trim();
  const languageKey = browsing && language === 'all' ? '' : language;
  const sourceKey = source && source !== 'all' ? source : '';
  const key = JSON.stringify(sourceKey
    ? [base, type, query.trim(), languageKey, artist.trim(), sort, limit, accountId, sourceKey]
    : [base, type, query.trim(), languageKey, artist.trim(), sort, limit, accountId]);
  const [state, setState] = React.useState(() => ({ key, sourceRevision, ...(cachedPage(key)?.page || emptyPage('loading')) }));
  const [loadingMore, setLoadingMore] = React.useState(false);
  const moreTokenRef = React.useRef(null);
  const [retryVersion, setRetryVersion] = React.useState(0);
  const [catalogChange, setCatalogChange] = React.useState(0);
  const [requestFailure, setRequestFailure] = React.useState(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const generationRef = React.useRef(0);
  const forcedRetryKey = React.useRef(null);
  const failedRefreshKey = React.useRef(null);
  const canLoad = Boolean(enabled && accountId && (allowAll || query.trim() || artist.trim() || languageKey));
  const previous = !canLoad && !retainWhileDisabled ? { key, ...emptyPage('idle') }
    : state.key === key && state.status !== 'idle' ? state
      : { key, sourceRevision, ...(cachedPage(key)?.page || emptyPage('loading')) };
  const current = previous.sourceRevision === sourceRevision ? previous
    : { ...previous, items: previous.items.filter(item => !isExternalEntity(item)), hasMore: false, sourceRevision };

  React.useEffect(() => {
    if (!browsing || !accountId || typeof window === 'undefined') return undefined;
    const onRevision = ({ detail }) => {
      if (detail?.base !== base || detail.subject !== accountId) return;
      if (!detail.changed && failedRefreshKey.current !== key) return;
      forcedRetryKey.current = key;
      setCatalogChange(value => value + 1);
    };
    const onLocalChange = () => {
      clearBrowseSnapshot(base, accountId, 'catalog-pages');
      setCatalogChange(value => value + 1);
    };
    window.addEventListener(CATALOG_REVISION_EVENT, onRevision);
    window.addEventListener('flaretune:catalog-song-updated', onLocalChange);
    return () => {
      window.removeEventListener(CATALOG_REVISION_EVENT, onRevision);
      window.removeEventListener('flaretune:catalog-song-updated', onLocalChange);
    };
  }, [accountId, base, browsing, key]);

  React.useEffect(() => {
    const generation = ++generationRef.current;
    const controller = new AbortController();
    setLoadingMore(false);
    setRequestFailure(null);
    setRefreshing(false);
    if (!canLoad) {
      if (!retainWhileDisabled) setState({ key, ...emptyPage('idle') });
      return () => controller.abort();
    }
    const cached = cachedPage(key);
    const forced = forcedRetryKey.current === key;
    forcedRetryKey.current = null;
    const revision = browsing ? currentCatalogRevision(base, accountId) : null;
    if (cached) {
      setState({ key, ...cached.page, sourceRevision });
      // Keep expanded lists intact when returning from a detail page.
      if (!forced && (cached.fresh || (!browsing && cached.page.items.length > limit))) return () => controller.abort();
    } else setState(previous => (recoverable || browsing) && previous.key === key && previous.sourceRevision === sourceRevision && previous.status === 'ready'
      ? previous
      : previous.key === key && previous.sourceRevision !== sourceRevision
      && previous.items.some(item => !isExternalEntity(item))
      ? { ...previous, items: previous.items.filter(item => !isExternalEntity(item)), hasMore: false, sourceRevision }
      : { key, sourceRevision, ...emptyPage('loading') });
    if (recoverable || browsing) setRefreshing(true);
    readCatalog(type, { query, language: languageKey, artist, sort, source: sourceKey || undefined, limit, signal: controller.signal, accountId })
      .then((result) => {
        if (generation === generationRef.current && sourceRevision === getMusicSourcesRevision()) {
          failedRefreshKey.current = null;
          const items = type === 'artists' ? mergeArtistPages([], result.items) : result.items;
          const page = { ...result, items, sourceRevision, status: 'ready' };
          rememberPage(key, page, revision);
          setState({ key, ...page });
          setRefreshing(false);
        }
      })
      .catch((error) => {
        if (error.name !== 'AbortError' && generation === generationRef.current && sourceRevision === getMusicSourcesRevision()) {
          setRefreshing(false);
          if (recoverable || browsing) {
            failedRefreshKey.current = key;
            setRequestFailure({ key, sourceRevision, kind: 'refresh' });
            setState(previous => previous.key === key && previous.sourceRevision === sourceRevision && previous.status === 'ready'
              ? previous : { key, sourceRevision, ...emptyPage('error') });
          } else if (!cached) setState({ key, ...emptyPage('error') });
        }
      });
    return () => controller.abort();
  }, [type, query, languageKey, artist, sort, sourceKey, limit, canLoad, key, retainWhileDisabled, refreshKey, sourceRevision,
    recoverable, retryVersion, catalogChange, accountId, base, browsing]);

  const retry = React.useCallback(() => {
    forcedRetryKey.current = key;
    setRetryVersion(value => value + 1);
  }, [key]);

  const loadMore = React.useCallback(async () => {
    if (!canLoad || loadingMore || moreTokenRef.current || ((recoverable || browsing) && refreshing) || current.status !== 'ready') return true;
    if (!current.hasMore) return true;
    const generation = generationRef.current;
    const token = {};
    moreTokenRef.current = token;
    setLoadingMore(true);
    if (recoverable || browsing) setRequestFailure(null);
    try {
      const revision = browsing ? currentCatalogRevision(base, accountId) : null;
      const result = await readCatalog(type, { query, language: languageKey, artist, sort, source: sourceKey || undefined, cursor: current.nextCursor, limit, accountId });
      if (generation === generationRef.current && sourceRevision === getMusicSourcesRevision()) {
        let items;
        if (type === 'artists') items = mergeArtistPages(current.items, result.items);
        else {
          const seen = new Set(current.items.map(item => (item?.id != null ? String(item.id) : null)));
          const extra = (result.items || []).filter(item => {
            const id = item?.id != null ? String(item.id) : null;
            if (!id) return true;
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
          });
          items = [...current.items, ...extra];
        }
        const page = { ...result, items, sourceRevision, status: 'ready' };
        rememberPage(key, page, revision);
        setState({ key, ...page });
      }
      return true;
    } catch {
      // Existing category pages retain their registered behavior; callers opt in.
      if ((recoverable || browsing) && generation === generationRef.current && sourceRevision === getMusicSourcesRevision()) {
        setRequestFailure({ key, sourceRevision, kind: 'more' });
      }
      return false;
    } finally {
      if (moreTokenRef.current === token) {
        moreTokenRef.current = null;
        if (generation === generationRef.current) setLoadingMore(false);
      }
    }
  }, [artist, languageKey, sort, sourceKey, limit, loadingMore, refreshing, query, current.hasMore, current.items, current.nextCursor,
    current.status, type, key, sourceRevision, recoverable, accountId, base, browsing, canLoad]);

  return { ...current, loadingMore, loadMore, retry,
    refreshing: (recoverable || browsing) && refreshing && current.status === 'ready',
    requestError: (recoverable || browsing) && requestFailure?.key === key && requestFailure.sourceRevision === sourceRevision ? requestFailure.kind : null };
}
