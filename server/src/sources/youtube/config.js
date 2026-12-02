import { YouTubeError } from './core.js';
import { YOUTUBE_CONTENT_LOCALES } from '../../../../shared/youtubeContentLocales.js';

export const YOUTUBE_TRANSLATION_LANGUAGES = Object.freeze(['en', 'zh-CN', 'zh-TW', 'ja', 'ko']);

export const DEFAULT_YOUTUBE_CONFIG = Object.freeze({
  contentLocale: 'auto',
  ...YOUTUBE_CONTENT_LOCALES.auto,
  lyricsEnabled: false,
  translationEnabled: true,
  translationLanguage: 'zh-CN',
});

const localeKeys = ['metadataLanguage', 'region', 'enrichOriginalTitles'];
const invalidConfiguration = () => new YouTubeError('INVALID_REQUEST', 400, 'Invalid YouTube extension configuration');

export function normalizeYouTubeConfig(value, base = DEFAULT_YOUTUBE_CONFIG) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'YouTube config must be a JSON object');
  }
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(DEFAULT_YOUTUBE_CONFIG, key)) {
      throw new YouTubeError('INVALID_REQUEST', 400, `Unsupported YouTube config key: ${key}`);
    }
  }
  const next = { ...base, ...value };
  if (Object.hasOwn(value, 'contentLocale') && typeof value.contentLocale !== 'string') throw invalidConfiguration();
  if (Object.hasOwn(value, 'contentLocale') && Object.hasOwn(YOUTUBE_CONTENT_LOCALES, value.contentLocale)) {
    Object.assign(next, { enrichOriginalTitles: false }, YOUTUBE_CONTENT_LOCALES[value.contentLocale]);
  } else if (localeKeys.some(key => Object.hasOwn(value, key))) {
    if (Object.hasOwn(value, 'contentLocale') && value.contentLocale !== 'legacy') throw invalidConfiguration();
    // Older clients and stored configurations may still supply the three original fields.
    next.contentLocale = Object.keys(YOUTUBE_CONTENT_LOCALES).find(key => {
      const preset = YOUTUBE_CONTENT_LOCALES[key];
      return preset.metadataLanguage === next.metadataLanguage && preset.region === next.region
        && Boolean(preset.enrichOriginalTitles) === next.enrichOriginalTitles;
    }) ?? 'legacy';
  } else if (Object.hasOwn(value, 'contentLocale')) throw invalidConfiguration();
  if (
    typeof next.metadataLanguage !== 'string'
    || !/^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/u.test(next.metadataLanguage)
    || typeof next.region !== 'string'
    || !/^[A-Z]{2}$/u.test(next.region)
    || typeof next.lyricsEnabled !== 'boolean'
    || typeof next.translationEnabled !== 'boolean'
    || typeof next.enrichOriginalTitles !== 'boolean'
    || !YOUTUBE_TRANSLATION_LANGUAGES.includes(next.translationLanguage)
  ) {
    throw invalidConfiguration();
  }
  return next;
}

export function parseYouTubeConfig(configJson) {
  if (configJson == null || configJson === '') return { ...DEFAULT_YOUTUBE_CONFIG };
  try {
    const parsed = typeof configJson === 'string' ? JSON.parse(configJson) : configJson;
    if (parsed && !Object.hasOwn(parsed, 'contentLocale')
      && (parsed.metadataLanguage ?? 'en') === 'en' && (parsed.region ?? 'US') === 'US') {
      return normalizeYouTubeConfig({ ...parsed, contentLocale: 'auto' });
    }
    return normalizeYouTubeConfig(parsed, DEFAULT_YOUTUBE_CONFIG);
  } catch {
    return { ...DEFAULT_YOUTUBE_CONFIG };
  }
}
