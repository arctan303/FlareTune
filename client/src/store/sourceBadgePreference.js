import React from 'react';

export const SOURCE_BADGE_STORAGE_KEY = 'flaretune:show-source-badges:v1';

const listeners = new Set();

export function readStoredShowSourceBadges(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(SOURCE_BADGE_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
    if (raw === '1' || raw === 'true') return true;
  } catch {
    // Ignore storage access errors and keep the default enabled state.
  }
  return true;
}

export function writeStoredShowSourceBadges(value, storage = globalThis.localStorage) {
  const next = Boolean(value);
  try {
    storage?.setItem(SOURCE_BADGE_STORAGE_KEY, next ? '1' : '0');
  } catch {
    // Ignore storage write errors while still updating active listeners.
  }
  for (const listener of listeners) listener(next);
  return next;
}

export function subscribeShowSourceBadges(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useShowSourceBadges() {
  const [show, setShow] = React.useState(() => readStoredShowSourceBadges());
  React.useEffect(() => {
    setShow(readStoredShowSourceBadges());
    const unsubscribe = subscribeShowSourceBadges(setShow);
    const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
    const handleStorage = (event) => {
      if (!event || event.key === SOURCE_BADGE_STORAGE_KEY || event.key === null) {
        setShow(readStoredShowSourceBadges());
      }
    };
    if (hasWindow) window.addEventListener('storage', handleStorage);
    return () => {
      unsubscribe();
      if (hasWindow) window.removeEventListener('storage', handleStorage);
    };
  }, []);
  return show;
}
