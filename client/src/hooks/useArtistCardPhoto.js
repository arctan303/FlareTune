import React from 'react';
import { getApiBaseUrl } from '../services/apiBase.js';
import { authenticatedFetch } from '../services/authenticatedFetch.js';
import { useUIStore } from '../store/useUIStore.js';
import { createArtistCardPhotoQueue } from '../utils/artistPhotoResources.js';
import { parseEntitySource } from '../utils/musicSource.js';
import { ARTIST_PHOTO_CACHE } from './useArtistPhotos.js';
import { useImageInView } from './useImageInView.js';
import { usePageActivity } from './usePageActivity.js';

const lookup = createArtistCardPhotoQueue();

export function useArtistCardPhoto(artist) {
  const { containerRef, inView } = useImageInView({ rootMargin: '0px' });
  const active = usePageActivity();
  const accountId = useUIStore(state => state.authSession?.authenticated ? state.authSession.user?.accountId : null);
  const artistId = /^[A-Za-z0-9_-]{1,160}$/u.test(artist.id || '') ? artist.id : null;
  // 未合并 YouTube（yt: / art_youtube_ / source=youtube）直接展示源封面，不查 /api/artist-photo?id=。
  const isYouTube = parseEntitySource(artist) === 'youtube';
  const base = getApiBaseUrl();
  const key = artistId ? JSON.stringify([base, accountId || '', artistId]) : null;
  const suppliedPhoto = artist.photoUrl || artist.coverUrl || null;
  // A fixed R2 portrait URL already carries its cache-busting revision; skip lookup but still listen for updates.
  const hasFixedPhoto = typeof suppliedPhoto === 'string' && suppliedPhoto.includes('/media/artist-photos/');
  const [photo, setPhoto] = React.useState(null);

  React.useEffect(() => {
    if (!artistId || isYouTube) { setPhoto(null); return undefined; }
    let currentPhotoChanged = false;
    const show = url => setPhoto({ key, url: url || null });
    const onUpdate = event => {
      if (event.detail?.artistId !== artistId) return;
      currentPhotoChanged = true;
      show(ARTIST_PHOTO_CACHE.get(artistId)?.[0]?.url || null);
    };
    window.addEventListener('flaretune:artist-photo', onUpdate);
    // 固定写真以服务端最新 suppliedPhoto 为准，换图事件到达后覆盖；非固定写真优先用缓存里的 R2 写真。
    setPhoto(hasFixedPhoto ? null : (ARTIST_PHOTO_CACHE.get(artistId)?.[0]?.url ? { key, url: ARTIST_PHOTO_CACHE.get(artistId)[0].url } : null));
    const knownUrl = ARTIST_PHOTO_CACHE.get(artistId)?.[0]?.url;
    const shouldLookup = Boolean(accountId && inView && active && !hasFixedPhoto && !knownUrl);
    const cancelQueued = !shouldLookup ? undefined : lookup(key, async () => {
      const response = await authenticatedFetch(`${base}/api/artist-photo?id=${encodeURIComponent(artistId)}`, {
        credentials: 'include', signal: AbortSignal.timeout(12_000),
        headers: { 'X-FlareTune-Expected-Account': accountId },
      });
      if (!response.ok) throw new Error('Artist photo unavailable');
      const body = await response.json();
      return body?.data?.primary || null;
    }, url => { if (!currentPhotoChanged) show(url); });
    return () => {
      cancelQueued?.();
      window.removeEventListener('flaretune:artist-photo', onUpdate);
    };
  }, [accountId, active, artistId, base, hasFixedPhoto, inView, isYouTube, key, suppliedPhoto]);

  return { containerRef, photoUrl: artistId && !isYouTube && photo?.key === key ? photo.url : null };
}
