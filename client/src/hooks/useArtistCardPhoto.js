import React from 'react';
import { getApiBaseUrl } from '../services/apiBase.js';
import { authenticatedFetch } from '../services/authenticatedFetch.js';
import { useUIStore } from '../store/useUIStore.js';
import { createArtistCardPhotoQueue } from '../utils/artistPhotoResources.js';
import { ARTIST_PHOTO_CACHE } from './useArtistPhotos.js';
import { useImageInView } from './useImageInView.js';
import { usePageActivity } from './usePageActivity.js';

const lookup = createArtistCardPhotoQueue();

export function useArtistCardPhoto(artist) {
  const { containerRef, inView } = useImageInView({ rootMargin: '0px' });
  const active = usePageActivity();
  const accountId = useUIStore(state => state.authSession?.authenticated ? state.authSession.user?.accountId : null);
  const artistId = artist.source === 'local' && /^art_loc_[A-Za-z0-9_-]{1,120}$/u.test(artist.id) ? artist.id : null;
  const base = getApiBaseUrl();
  const key = accountId && artistId ? JSON.stringify([base, accountId, artistId]) : null;
  const suppliedPhoto = artist.photoUrl || artist.coverUrl || null;
  const [photo, setPhoto] = React.useState(null);

  React.useEffect(() => {
    if (!key || !inView || !active) return undefined;
    let currentPhotoChanged = false;
    const show = url => setPhoto({ key, url, suppliedPhoto });
    const onUpdate = event => {
      if (event.detail?.artistId !== artistId) return;
      currentPhotoChanged = true;
      show(ARTIST_PHOTO_CACHE.get(artistId)?.[0]?.url || null);
    };
    window.addEventListener('flaretune:artist-photo', onUpdate);
    const knownUrl = !suppliedPhoto && ARTIST_PHOTO_CACHE.get(artistId)?.[0]?.url;
    if (knownUrl) show(knownUrl);
    const cancelQueued = suppliedPhoto || knownUrl ? undefined : lookup(key, async () => {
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
  }, [accountId, active, artistId, base, inView, key, suppliedPhoto]);

  return { containerRef, photoUrl: key && photo?.key === key && photo.suppliedPhoto === suppliedPhoto ? photo.url : null };
}
