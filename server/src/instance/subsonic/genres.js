import { isValidSongLanguage, SONG_LANGUAGES } from '../../utils/songLanguage.js';

const GENRE_LABELS = Object.freeze({
  zh: { zh: '中文', en: 'Chinese' },
  en: { zh: '英语', en: 'English' },
  ja: { zh: '日语', en: 'Japanese' },
  ko: { zh: '韩语', en: 'Korean' },
  instrumental: { zh: '纯音乐', en: 'Instrumental' },
  yue: { zh: '粤语', en: 'Cantonese' },
  ru: { zh: '俄语', en: 'Russian' },
  es: { zh: '西班牙语', en: 'Spanish' },
  fr: { zh: '法语', en: 'French' },
  de: { zh: '德语', en: 'German' },
  sv: { zh: '瑞典语', en: 'Swedish' },
  vi: { zh: '越南语', en: 'Vietnamese' },
  it: { zh: '意大利语', en: 'Italian' },
  th: { zh: '泰语', en: 'Thai' },
  pt: { zh: '葡萄牙语', en: 'Portuguese' },
  other: { zh: '其他', en: 'Other' },
});

const ALIAS_TO_CODE = new Map();
for (const code of SONG_LANGUAGES) {
  ALIAS_TO_CODE.set(code, code);
  const labels = GENRE_LABELS[code];
  if (labels) {
    ALIAS_TO_CODE.set(labels.zh.toLowerCase(), code);
    ALIAS_TO_CODE.set(labels.en.toLowerCase(), code);
  }
}
for (const [alias, code] of [
  ['国语', 'zh'], ['华语', 'zh'], ['汉语', 'zh'], ['mandarin', 'zh'], ['cpop', 'zh'], ['c-pop', 'zh'],
  ['英文', 'en'], ['eng', 'en'],
  ['日文', 'ja'], ['jp', 'ja'], ['jpop', 'ja'], ['j-pop', 'ja'],
  ['韩文', 'ko'], ['kr', 'ko'], ['kpop', 'ko'], ['k-pop', 'ko'],
  ['广东话', 'yue'], ['cantopop', 'yue'],
  ['轻音乐', 'instrumental'], ['器乐', 'instrumental'], ['伴奏', 'instrumental'],
  ['西语', 'es'], ['法文', 'fr'], ['德文', 'de'], ['俄文', 'ru'], ['越语', 'vi'], ['意语', 'it'], ['泰文', 'th'], ['葡语', 'pt'],
]) {
  ALIAS_TO_CODE.set(alias.toLowerCase(), code);
}

const useChinese = uiLanguage => uiLanguage === 'zh';

export function genreLabel(code, uiLanguage = 'auto') {
  if (!isValidSongLanguage(code)) return null;
  const entry = GENRE_LABELS[code];
  if (!entry) return null;
  return useChinese(uiLanguage) ? entry.zh : entry.en;
}

export function parseSubsonicGenre(raw) {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized.length > 64) return null;
  return ALIAS_TO_CODE.get(normalized) ?? null;
}

export function songGenreFields(language, uiLanguage = 'auto') {
  const label = genreLabel(language, uiLanguage);
  if (!label) return {};
  return { genre: label, genres: [{ name: label }] };
}

export async function readGenres(db, scope, uiLanguage = 'auto') {
  const { results = [] } = await db.prepare(`
    SELECT t.language, COUNT(*) AS song_count, COUNT(DISTINCT t.album_id) AS album_count
    FROM tracks t
    WHERE (${scope.trackSql}) AND t.language IS NOT NULL AND TRIM(t.language) <> ''
    GROUP BY t.language
    ORDER BY song_count DESC, t.language ASC
  `).bind(...scope.trackBindings).all();
  const merged = new Map();
  for (const row of results) {
    const code = isValidSongLanguage(row.language) ? row.language : null;
    if (!code) continue;
    const label = genreLabel(code, uiLanguage);
    if (!label) continue;
    const prev = merged.get(label) || { value: label, songCount: 0, albumCount: 0 };
    prev.songCount += Number(row.song_count) || 0;
    prev.albumCount += Number(row.album_count) || 0;
    merged.set(label, prev);
  }
  return [...merged.values()].sort((a, b) => b.songCount - a.songCount || a.value.localeCompare(b.value));
}
