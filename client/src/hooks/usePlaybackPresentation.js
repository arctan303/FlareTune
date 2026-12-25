import React from 'react';
import { resolveCoverUrl } from '../utils.js';
import { usePrivateMediaSource } from './usePrivateMediaSource.js';
import { imageLoadRegistry } from '../utils/imageLoadRegistry.js';
import { localizeUnknownArtist, useLocale } from '../i18n/index.js';

const DEFAULT_TITLE = 'FlareTune';
const DEFAULT_FAVICON = '/favicon.svg';

const MEDIA_ERROR_SENTINEL = '__flaretune_media_error__';

export function selectPlaybackFavicon(coverUrl, resolvedCoverUrl, isPlaying, registry = imageLoadRegistry) {
  if (!isPlaying || !coverUrl) return DEFAULT_FAVICON;
  if (!registry.isPrivateMediaUrl(coverUrl)) return coverUrl;
  if (!resolvedCoverUrl) return DEFAULT_FAVICON;
  if (registry.getReadySource(coverUrl) === resolvedCoverUrl) return resolvedCoverUrl;
  if (registry.shouldLoadPrivately?.(coverUrl) === false && resolvedCoverUrl === coverUrl) {
    return registry.getReadySource(coverUrl, MEDIA_ERROR_SENTINEL) === MEDIA_ERROR_SENTINEL
      ? DEFAULT_FAVICON
      : resolvedCoverUrl;
  }
  return DEFAULT_FAVICON;
}

export function updateFavicon(iconUrl, root = document) {
  const iconLinks = root.querySelectorAll('link[rel="icon"], link[rel="shortcut icon"]');
  const isDefault = !iconUrl || iconUrl === DEFAULT_FAVICON;

  iconLinks.forEach((link) => {
    if (isDefault) {
      if (!link.dataset.originalHref) return;
      link.setAttribute('href', link.dataset.originalHref);
      if (link.dataset.originalType) link.setAttribute('type', link.dataset.originalType);
      else link.removeAttribute('type');
      if (link.dataset.originalSizes) link.setAttribute('sizes', link.dataset.originalSizes);
      else link.removeAttribute('sizes');
      return;
    }

    if (!link.dataset.originalHref) {
      link.dataset.originalHref = link.getAttribute('href') || DEFAULT_FAVICON;
      const type = link.getAttribute('type');
      if (type) link.dataset.originalType = type;
      const sizes = link.getAttribute('sizes');
      if (sizes) link.dataset.originalSizes = sizes;
    }
    link.setAttribute('href', iconUrl);
    link.removeAttribute('type');
    link.removeAttribute('sizes');
  });
}

export function usePlaybackPresentation(currentSong, isPlaying) {
  const locale = useLocale();
  const lastFaviconRef = React.useRef(DEFAULT_FAVICON);
  const coverUrl = resolveCoverUrl(currentSong?.cover_url || '');
  const resolvedCoverUrl = usePrivateMediaSource(coverUrl);
  const [registryRevision, setRegistryRevision] = React.useState(0);

  React.useEffect(() => imageLoadRegistry.subscribeVisibility(() => {
    setRegistryRevision((value) => value + 1);
  }), []);

  React.useEffect(() => {
    const nextTitle = currentSong && isPlaying
      ? `${currentSong.title} - ${localizeUnknownArtist(currentSong.artist)}`
      : DEFAULT_TITLE;
    const syncTitle = () => { document.title = nextTitle; };
    if (document.title !== nextTitle) {
      syncTitle();
    }

    // History traversal can restore the browser tab's saved title while the
    // DOM title still equals nextTitle. Chromium also ignores a same-value
    // assignment here, so force a real change within the same task before
    // restoring the current title. Neither value comes from history state.
    let titleTimer;
    const restorePlaybackTitle = () => {
      window.clearTimeout(titleTimer);
      titleTimer = window.setTimeout(() => {
        if (document.title === nextTitle) document.title = '';
        syncTitle();
      }, 0);
    };
    window.addEventListener('popstate', restorePlaybackTitle);
    window.addEventListener('pageshow', restorePlaybackTitle);

    const nextFavicon = selectPlaybackFavicon(coverUrl, resolvedCoverUrl, Boolean(currentSong && isPlaying));
    if (lastFaviconRef.current !== nextFavicon) {
      lastFaviconRef.current = nextFavicon;
      updateFavicon(nextFavicon);
    }
    return () => {
      window.removeEventListener('popstate', restorePlaybackTitle);
      window.removeEventListener('pageshow', restorePlaybackTitle);
      window.clearTimeout(titleTimer);
    };
  }, [currentSong, isPlaying, coverUrl, resolvedCoverUrl, locale, registryRevision]);

  React.useEffect(() => {
    return () => {
      document.title = DEFAULT_TITLE;
      updateFavicon(DEFAULT_FAVICON);
    };
  }, []);
}
