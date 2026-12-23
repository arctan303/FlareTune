import { isValidSongLanguage } from '../../utils/songLanguage.js';

const UNKNOWN_BCP47_TAGS = new Set(['und', 'mul', 'mis', 'zxx']);
const BCP47_ALIASES = Object.freeze({ cmn: 'zh' });

function parsePrimaryTag(tag) {
  if (typeof tag !== 'string' || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/iu.test(tag)) return null;
  const primary = tag.toLowerCase().split('-')[0];
  if (UNKNOWN_BCP47_TAGS.has(primary) || (primary.length === 3 && primary >= 'qaa' && primary <= 'qtz')) {
    return null;
  }
  return BCP47_ALIASES[primary] ?? primary;
}

function mapPrimaryLanguage(primary) {
  if (!primary) return null;
  return isValidSongLanguage(primary) ? primary : 'other';
}

// Only accept explicit original audio, never text/subtitles, locale, inferred
// country or a dubbed/descriptive mix selected by a viewer's account.
export function originalAudioLanguage(info) {
  const audio = info?.streaming_data?.adaptive_formats ?? [];
  const primaryTags = new Set(audio.filter(f => f.has_audio && !f.has_video && !f.has_text
    && f.is_original && !f.is_dubbed && !f.is_auto_dubbed && !f.is_descriptive && !f.is_secondary)
    .map(f => parsePrimaryTag(f.language)).filter(Boolean));
  return primaryTags.size === 1 ? mapPrimaryLanguage([...primaryTags][0]) : null;
}
