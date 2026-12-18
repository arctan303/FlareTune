import { isValidSongLanguage } from '../../utils/songLanguage.js';

function languageOf(tag) {
  if (typeof tag !== 'string' || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/iu.test(tag)) return null;
  const value = tag.toLowerCase().split('-')[0];
  return isValidSongLanguage(value) ? value : null;
}

// Only accept explicit original audio, never text/subtitles, locale, inferred
// country or a dubbed/descriptive mix selected by a viewer's account.
export function originalAudioLanguage(info) {
  const audio = info?.streaming_data?.adaptive_formats ?? [];
  const tags = new Set(audio.filter(f => f.has_audio && !f.has_video && !f.has_text
    && f.is_original && !f.is_dubbed && !f.is_auto_dubbed && !f.is_descriptive && !f.is_secondary)
    .map(f => languageOf(f.language)).filter(Boolean));
  return tags.size === 1 ? [...tags][0] : null;
}
