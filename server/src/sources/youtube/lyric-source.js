import { createLyricDocument, splitYouTubeLyricInterludes } from '../../utils/lyricDocument.js';
import { isValidLyricTranslationTarget } from '../../../../shared/lyricSources.js';
import { YOUTUBE_TRANSLATION_LANGUAGES } from './config.js';
import { digest, extractVideoId, YouTubeError } from './core.js';

const targetOf = value => (value === 'zh' ? 'zh-CN' : value === 'zh-Hant' ? 'zh-TW' : value);

async function bodyHash(document) {
  return digest(document.lines.map(line => String(line.text || '').trim()).filter(Boolean).join('\n'));
}

export async function resolveYouTubeLyrics({
  service,
  config,
  track,
  signal,
  targetLanguage: requestedLanguage,
  workbench = false,
} = {}) {
  if (!config?.lyricsEnabled) return null;
  const videoId = extractVideoId(track);
  signal?.throwIfAborted?.();

  const requestedLocale = targetOf(requestedLanguage || (!workbench && config.translationLanguage) || 'zh-CN');
  const supported = YOUTUBE_TRANSLATION_LANGUAGES.includes(requestedLocale);
  const targetLanguage = workbench && !supported ? config.metadataLanguage : requestedLocale;
  if (!workbench && !supported) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Unsupported YouTube lyric translation target language');
  }

  const native = await service.lyrics(videoId, {
    hl: targetLanguage,
    includeTranslation: workbench ? supported : config.translationEnabled,
    songLanguage: track?.language,
    signal,
  });
  signal?.throwIfAborted?.();

  if (native?.status !== 'available' || !native.text?.trim()) return null;

  const trackId = track?.id || `trk_youtube_${videoId}`;
  const language = native.translation?.language;
  const knownLanguage = isValidLyricTranslationTarget(language) || ['zh-CN', 'zh-TW'].includes(language);
  const translated = native.translation?.state === 'ready' && Array.isArray(native.translation.lines)
    && Array.isArray(native.lines) && native.translation.lines.length === native.lines.length
    && native.translation.lines.every(line => typeof line === 'string');
  const lines = Array.isArray(native.lines) ? native.lines.map(({ tlyric: _discard, ...line }, index) =>
    translated ? { ...line, tlyric: native.translation.lines[index] } : line)
    : native.text.split(/\r?\n/u).map(text => ({ text }));
  const normalized = splitYouTubeLyricInterludes(lines, native.interludes);
  const document = createLyricDocument({
    source: 'youtube',
    format: native.syncMode === 'word' ? 'lyricsfile' : native.syncMode === 'line' ? 'lrc' : 'plain',
    lines: normalized.lines,
    interludes: normalized.interludes,
    providerMeta: {
      providerLyricId: trackId,
      matchedTitle: track?.title,
      matchedArtist: track?.artist,
      matchedDuration: track?.duration,
      ...(translated && knownLanguage ? { translationLanguage: language } : {}),
    },
  });
  if (!document.lines.length) return null;

  const translation = native.translation || {
    supported: false,
    state: 'unavailable',
    targetLanguage,
    language: null,
    source: 'youtube',
    kind: 'machine',
    lines: [],
  };

  return {
    quality: document.syncMode === 'line' || document.syncMode === 'word' ? 'good' : 'weak',
    document,
    translation,
    provenance: {
      providerLyricId: trackId,
      matchedTitle: track?.title || '',
      matchedArtist: track?.artist || '',
      matchedDuration: track?.duration ?? null,
    },
    sourceRef: { videoId, targetLanguage },
    textHash: await bodyHash(document),
  };
}
