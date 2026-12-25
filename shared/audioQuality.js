export const AUDIO_QUALITY_TIERS = Object.freeze(['standard', 'high', 'lossless']);
export const DEFAULT_AUDIO_QUALITY = 'high';
export const AUDIO_QUALITY_STORAGE_KEY = 'flaretune:online-audio-quality:v1';
export const AUDIO_QUALITY_HEADER = 'X-FlareTune-Audio-Quality';

export function isAudioQuality(value) {
  return typeof value === 'string' && AUDIO_QUALITY_TIERS.includes(value.trim());
}

// Missing/empty values use the documented default (`high`). Any other value
// is invalid and returns null so each protocol can reject it explicitly.
export function parseAudioQuality(value) {
  if (value === undefined || value === null) return DEFAULT_AUDIO_QUALITY;
  const trimmed = String(value).trim();
  if (!trimmed) return DEFAULT_AUDIO_QUALITY;
  return AUDIO_QUALITY_TIERS.includes(trimmed) ? trimmed : null;
}

function editUrlParam(url, mutate) {
  if (typeof url !== 'string' || !url) return url;
  const protocolRelative = url.startsWith('//');
  const isRelative = !/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(url) && !protocolRelative;
  const hadLeadingSlash = url.startsWith('/');
  let parsed;
  try {
    parsed = new URL(url, 'https://flaretune.local');
  } catch {
    return url;
  }
  mutate(parsed.searchParams);
  if (isRelative) {
    const path = hadLeadingSlash ? parsed.pathname : parsed.pathname.replace(/^\//u, '');
    return `${path}${parsed.search}${parsed.hash}`;
  }
  if (protocolRelative) return `//${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`;
  return parsed.href;
}

export function withAudioQuality(url, quality) {
  const tier = isAudioQuality(quality) ? quality.trim() : DEFAULT_AUDIO_QUALITY;
  return editUrlParam(url, (params) => {
    params.set('quality', tier);
  });
}

export function stripAudioQuality(url) {
  return editUrlParam(url, (params) => {
    params.delete('quality');
  });
}

export function readStoredAudioQuality(storage) {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem?.(AUDIO_QUALITY_STORAGE_KEY);
    return isAudioQuality(raw) ? raw.trim() : DEFAULT_AUDIO_QUALITY;
  } catch {
    return DEFAULT_AUDIO_QUALITY;
  }
}

export function writeStoredAudioQuality(quality, storage) {
  if (!isAudioQuality(quality)) return false;
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem?.(AUDIO_QUALITY_STORAGE_KEY, quality.trim());
    return true;
  } catch {
    return false;
  }
}
