const KANA = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', を: 'o', ん: 'n',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  ゔ: 'vu',
};

const DIGRAPHS = {
  き: 'ky', し: 'sh', ち: 'ch', に: 'ny', ひ: 'hy', み: 'my', り: 'ry',
  ぎ: 'gy', じ: 'j', ぢ: 'j', び: 'by', ぴ: 'py',
};

const SMALL_VOWELS = { ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o' };

const CJK_RUN_RE = /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]+/gu;
const LATIN_RUN_RE = /[a-z0-9]+/gu;
const TOKEN_SCAN_RE = /([\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]+)|([a-z0-9]+)/gu;
const MAX_FTS_TERMS = 24;

function foldLatinDiacritics(nfkcLowerText) {
  // Fold Latin combining marks (e.g. café -> cafe) without decomposing Kana dakuten/handakuten.
  return nfkcLowerText.replace(/[^\u3000-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\s]+/gu, (segment) =>
    segment.normalize('NFD').replace(/[\u0300-\u036f]/gu, ''),
  );
}

/**
 * Normalize text for search indexing and query parsing: NFKC + lowercase + collapsed whitespace.
 * @param {unknown} input
 * @returns {string}
 */
export function normalizeSearchText(input) {
  return String(input ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Romanize Japanese Hiragana/Katakana runs into ASCII romaji while preserving ASCII tokens
 * and word boundaries across whitespace/non-kana characters.
 * @param {unknown} input
 * @returns {string}
 */
export function romanizeKana(input) {
  const normalized = foldLatinDiacritics(normalizeSearchText(input));
  if (!normalized) return '';

  const chars = [...normalized].map((char) => {
    const code = char.codePointAt(0);
    return code >= 0x30a1 && code <= 0x30f6 ? String.fromCodePoint(code - 0x60) : char;
  });

  let result = '';
  const pushSpace = () => {
    if (result.length > 0 && !result.endsWith(' ')) result += ' ';
  };

  for (let i = 0; i < chars.length; i += 1) {
    const char = chars[i];
    const next = chars[i + 1];
    if (char === 'っ') {
      const nextSound = DIGRAPHS[next] || KANA[next] || '';
      result += nextSound.startsWith('ch') ? 't' : nextSound[0] || '';
    } else if (char === 'ー') {
      result += result.match(/[aeiou](?!.*[aeiou])/u)?.[0] || '';
    } else if (DIGRAPHS[char] && ['ゃ', 'ゅ', 'ょ'].includes(next)) {
      result += DIGRAPHS[char] + { ゃ: 'a', ゅ: 'u', ょ: 'o' }[next];
      i += 1;
    } else if (KANA[char]) {
      result += KANA[char];
      if (SMALL_VOWELS[next] && /[aeiou]$/u.test(result)) {
        result = result.slice(0, -1) + SMALL_VOWELS[next];
        i += 1;
      }
    } else if (/[a-z0-9]/u.test(char)) {
      result += char;
    } else {
      pushSpace();
    }
  }
  return result.trim();
}

/**
 * Extract Latin words plus CJK 1-grams and 2-grams for FTS5 substring & short-query indexing.
 * @param {unknown} text
 * @returns {string}
 */
export function buildSearchGrams(text) {
  const raw = String(text ?? '').normalize('NFKC');
  if (!raw.trim()) return '';

  const grams = new Set();

  // Extract camelCase sub-words before lowercasing so compounds like "HelloWorld" also match "world".
  const camelSplit = raw.replace(/([a-z])([A-Z])/gu, '$1 $2').toLowerCase();
  const foldedCamel = foldLatinDiacritics(camelSplit);
  for (const match of foldedCamel.matchAll(LATIN_RUN_RE)) {
    grams.add(match[0]);
  }

  const folded = foldLatinDiacritics(raw.toLowerCase());
  for (const match of folded.matchAll(LATIN_RUN_RE)) {
    grams.add(match[0]);
  }

  for (const match of folded.matchAll(CJK_RUN_RE)) {
    const chars = [...match[0]];
    for (let i = 0; i < chars.length; i += 1) {
      grams.add(chars[i]);
      if (i + 1 < chars.length) {
        grams.add(chars[i] + chars[i + 1]);
      }
    }
  }

  return Array.from(grams).join(' ');
}

function escapeFtsPhrase(term) {
  return `"${String(term).replace(/"/gu, '""')}"`;
}

/**
 * Convert an untrusted user search string into a safe SQLite FTS5 MATCH expression.
 * Returns empty string when the input contains no searchable tokens.
 * @param {unknown} rawQuery
 * @returns {string}
 */
export function buildFtsMatchQuery(rawQuery) {
  const normalized = foldLatinDiacritics(normalizeSearchText(rawQuery));
  if (!normalized) return '';

  const terms = [];
  const seen = new Set();
  const pushTerm = (term) => {
    if (!term || seen.has(term) || terms.length >= MAX_FTS_TERMS) return;
    seen.add(term);
    terms.push(term);
  };

  for (const match of normalized.matchAll(TOKEN_SCAN_RE)) {
    if (terms.length >= MAX_FTS_TERMS) break;
    const cjk = match[1];
    const latin = match[2];
    if (latin) {
      pushTerm(`${escapeFtsPhrase(latin)}*`);
    } else if (cjk) {
      const chars = [...cjk];
      if (chars.length === 1) {
        pushTerm(escapeFtsPhrase(chars[0]));
      } else if (chars.length === 2) {
        pushTerm(escapeFtsPhrase(chars[0] + chars[1]));
      } else {
        for (let i = 0; i < chars.length - 1; i += 1) {
          pushTerm(escapeFtsPhrase(chars[i] + chars[i + 1]));
          if (terms.length >= MAX_FTS_TERMS) break;
        }
      }
    }
  }

  return terms.join(' ');
}

/**
 * Precompute all normalized FTS5 index columns for a track row.
 * @param {{ title?: string, artist?: string, album?: string }} fields
 */
export function buildTrackSearchFields({ title = '', artist = '', album = '' } = {}) {
  const titleNorm = normalizeSearchText(title);
  const artistNorm = normalizeSearchText(artist);
  const albumNorm = normalizeSearchText(album);

  const romanizedParts = [];
  const romanizedSeen = new Set();
  for (const value of [title, artist, album]) {
    const rom = romanizeKana(value);
    if (rom && !romanizedSeen.has(rom)) {
      romanizedSeen.add(rom);
      romanizedParts.push(rom);
    }
  }

  const gramTokens = new Set();
  for (const value of [title, artist, album]) {
    const grams = buildSearchGrams(value);
    if (!grams) continue;
    for (const token of grams.split(' ')) {
      if (token) gramTokens.add(token);
    }
  }

  return {
    title_norm: titleNorm,
    artist_norm: artistNorm,
    album_norm: albumNorm,
    romanized_norm: romanizedParts.join(' '),
    search_grams: Array.from(gramTokens).join(' '),
  };
}
