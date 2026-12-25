import { fetchLimitedJson } from './lyricSourceHttp.js';
import { LyricSourceError } from './lyricSourceError.js';
import {
  createProviderMeta,
  normalizeDurationSeconds,
  rankLyricCandidates,
  splitArtistKeys,
  splitArtistLabels,
  stripCustomKrcTitleSuffixes,
} from './lyricSourceMatching.js';
import {
  createLyricDocument,
  LYRIC_DOCUMENT_LIMITS,
  parseLrcDocument,
} from '../utils/lyricDocument.js';
import { isNonLyricText } from '../utils/lyricsParsing.js';

const DEFAULT_TIMEOUT_MS = 5_000;
const LRC_TIMESTAMP_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const LRC_METADATA_REGEX = /^\[[A-Za-z][\w-]*:/;

const CUSTOM_LRC_RANKING_OPTIONS = Object.freeze({
  titleKeys: ['name', 'song', 'songname', 'trackName'],
  artistKeys: ['artistName', 'singer', 'singername'],
  albumKeys: ['albumName', 'album', 'album_name'],
  durationKeys: ['duration'],
});

const fetchCustomLrcJson = (fetchImpl, url, options) => fetchLimitedJson(fetchImpl, url, { ...options, provider: 'custom_lrc' });

const lrcFractionToSeconds = (fraction = '') => {
  if (!fraction) return 0;
  if (fraction.length === 1) return Number(fraction) / 10;
  if (fraction.length === 2) return Number(fraction) / 100;
  return Number(fraction.slice(0, 3).padEnd(3, '0')) / 1_000;
};

export function parseLrcTimestampEntries(lrcText) {
  if (typeof lrcText !== 'string' || !lrcText.trim()) return [];
  const entries = [];
  for (const rawLine of lrcText.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || LRC_METADATA_REGEX.test(trimmed)) continue;
    const matches = [...trimmed.matchAll(LRC_TIMESTAMP_REGEX)];
    const text = trimmed.replace(LRC_TIMESTAMP_REGEX, '').trim();
    if (!text || isNonLyricText(text)) continue;
    for (const match of matches) {
      const time = (Number(match[1]) * 60) + Number(match[2]) + lrcFractionToSeconds(match[3]);
      entries.push({ time, text });
    }
  }
  return entries;
}

export function alignTranslationToLines(lines, tlyricText) {
  const tEntries = parseLrcTimestampEntries(tlyricText);
  if (tEntries.length === 0) return lines;

  // Match lyric lines to translation entries 1-to-1 by closest timestamp within 250ms
  // so YRC/word-timed lyrics align reliably without multiple lines stealing one translation.
  const pairs = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (line.time === undefined || line.time === null || !Number.isFinite(line.time)) continue;
    for (let entryIndex = 0; entryIndex < tEntries.length; entryIndex += 1) {
      const delta = Math.abs(tEntries[entryIndex].time - line.time);
      if (delta <= 0.25) pairs.push({ lineIndex, entryIndex, delta });
    }
  }
  pairs.sort((a, b) => a.delta - b.delta || a.lineIndex - b.lineIndex || a.entryIndex - b.entryIndex);
  const usedLines = new Set();
  const usedEntries = new Set();
  const assigned = new Map();
  for (const { lineIndex, entryIndex } of pairs) {
    if (usedLines.has(lineIndex) || usedEntries.has(entryIndex)) continue;
    usedLines.add(lineIndex);
    usedEntries.add(entryIndex);
    assigned.set(lineIndex, tEntries[entryIndex].text);
  }
  if (assigned.size === 0) return lines;
  return lines.map((line, index) => {
    const text = assigned.get(index);
    return text ? { ...line, tlyric: text } : line;
  });
}

export function buildCustomLrcSearchKeywords(song) {
  const title = String(song?.title || song?.name || '').trim();
  if (!title) return [];
  const artist = String(song?.artist || '').trim();
  const artistLabels = splitArtistLabels(artist);
  const primaryArtist = artistLabels[0] || '';
  const cleanTitle = stripCustomKrcTitleSuffixes(title) || title;

  const variants = [
    artist ? `${title} ${artist}` : title,
    primaryArtist && primaryArtist !== artist ? `${title} ${primaryArtist}` : '',
    cleanTitle !== title && artist ? `${cleanTitle} ${artist}` : '',
    cleanTitle !== title && primaryArtist ? `${cleanTitle} ${primaryArtist}` : '',
    title,
  ].filter(Boolean);

  return [...new Set(variants.map((v) => v.trim()).filter(Boolean))].slice(0, 4);
}

function parseWordTimedLrc(text, providerMeta) {
  const { maxLyricTextLength, maxLineTextLength, maxLines, maxWords, maxTimeSeconds } = LYRIC_DOCUMENT_LIMITS;
  if (typeof text !== 'string' || text.length > maxLyricTextLength) return null;
  const lines = [];
  let wordCount = 0;
  for (const row of text.split(/\r?\n/u)) {
    const line = row.trimStart();
    if (!line.trim() || LRC_METADATA_REGEX.test(line) || /^\{.*\}\s*$/u.test(line)) continue;
    const header = /^\[(\d{1,9}),(\d{1,9})\](.*)$/u.exec(line);
    if (!header) return null;
    const time = Number(header[1]) / 1000;
    const endTime = (Number(header[1]) + Number(header[2])) / 1000;
    const payload = header[3];
    if (endTime > maxTimeSeconds || payload.length > maxLineTextLength * 26) return null;
    if (!payload.trim()) continue;
    const wordTags = [...payload.matchAll(/\((\d{1,9}),(\d{1,9}),\d{1,4}\)/gu)];
    if (wordTags[0]?.index !== 0) return null;
    wordCount += wordTags.length;
    if (wordCount > maxWords || lines.length >= maxLines) return null;
    const words = wordTags.map((tag, index) => {
      const startTime = Number(tag[1]) / 1000;
      return { startTime, endTime: (Number(tag[1]) + Number(tag[2])) / 1000,
        text: payload.slice(tag.index + tag[0].length, wordTags[index + 1]?.index ?? payload.length) };
    });
    if (words.some(word => /\([-+]?\d+\s*,/u.test(word.text))) return null;
    lines.push({ time, endTime, text: words.map(word => word.text).join(''), words });
  }
  try {
    const document = createLyricDocument({ source: 'custom_lrc', format: 'lrc', lines, providerMeta });
    return document.syncMode === 'word' ? document : null;
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) return null;
    throw error;
  }
}

export function parseCustomLrcLyricDocument(data, { providerMeta } = {}) {
  if (data?.nolyric === true || data?.uncollected === true) {
    throw new LyricSourceError('unavailable', 'custom_lrc', 'lyrics', 'CustomLrc song has no lyrics');
  }
  const baseDocument = parseWordTimedLrc(data?.yrc?.lyric, providerMeta)
    ?? parseWordTimedLrc(data?.klyric?.lyric, providerMeta)
    ?? parseLrcDocument(data?.lrc?.lyric, { source: 'custom_lrc', format: 'lrc', providerMeta });
  if (!baseDocument.lines || baseDocument.lines.length === 0) {
    throw new LyricSourceError('unavailable', 'custom_lrc', 'lyrics', 'CustomLrc lyric contains no valid lines');
  }

  const tlyricText = data?.tlyric?.lyric;
  if (typeof tlyricText === 'string' && tlyricText.trim()) {
    const linesWithTranslation = alignTranslationToLines(baseDocument.lines, tlyricText);
    return createLyricDocument({
      source: 'custom_lrc',
      format: 'lrc',
      lines: linesWithTranslation,
      providerMeta,
    });
  }

  return baseDocument;
}

export async function searchCustomLrcSelections(song, signal, {
  fetchImpl = (url, init) => fetch(url, init),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  config,
  requestBudget,
} = {}) {
  if (!config?.enabled) throw new LyricSourceError('unavailable', 'custom_lrc', 'config', 'Lyric source is disabled');
  const title = String(song?.title || song?.name || '').trim();
  const primaryArtist = splitArtistKeys(song?.artist)[0];
  if (!title || !primaryArtist) {
    throw new LyricSourceError('invalid', 'custom_lrc', 'search', 'custom_lrc matching requires title and primary artist');
  }

  let firstError = null;
  for (const keyword of buildCustomLrcSearchKeywords(song)) {
    try {
      const searchUrl = new URL(config.searchUrl);
      searchUrl.search = new URLSearchParams({ s: keyword, type: '1', offset: '0', limit: '10' });
      const urls = [searchUrl.href];
      let searchData = null;
      let lastEndpointError = null;
      for (const url of urls) {
        try {
          const data = await fetchCustomLrcJson(fetchImpl, url, { stage: 'search', timeoutMs, signal, requestBudget });
          if (data?.code === 200) {
            searchData = data;
            break;
          }
          if (data?.code === 404) {
            lastEndpointError = new LyricSourceError('unavailable', 'custom_lrc', 'search', 'custom_lrc search returned 404');
            break;
          }
          lastEndpointError = new LyricSourceError('upstream', 'custom_lrc', 'search', `custom_lrc search returned code ${data?.code}`);
        } catch (error) {
          if (error instanceof LyricSourceError && error.kind === 'aborted') throw error;
          lastEndpointError = error;
        }
      }
      if (!searchData) {
        if (lastEndpointError) throw lastEndpointError;
        continue;
      }

      const rawSongs = Array.isArray(searchData?.result?.songs) ? searchData.result.songs : [];
      const candidates = rawSongs.map((rawSong) => {
        const artistName = Array.isArray(rawSong?.artists)
          ? rawSong.artists.map((a) => a?.name).filter(Boolean).join(' / ')
          : (Array.isArray(rawSong?.ar)
            ? rawSong.ar.map((a) => a?.name).filter(Boolean).join(' / ')
            : (rawSong?.artist || ''));
        const albumName = typeof rawSong?.album?.name === 'string'
          ? rawSong.album.name
          : (typeof rawSong?.al?.name === 'string'
            ? rawSong.al.name
            : (typeof rawSong?.album === 'string' ? rawSong.album : ''));
        const duration = rawSong?.duration ?? rawSong?.dt;
        return {
          ...rawSong,
          name: rawSong?.name || '',
          artistName,
          albumName,
          duration,
        };
      });

      const selections = rankLyricCandidates(candidates, song, CUSTOM_LRC_RANKING_OPTIONS)
        .filter((selection) => (
          selection.candidate?.id !== undefined
          && selection.candidate?.id !== null
          && String(selection.candidate.id)
        ));

      if (selections.length > 0) return selections;
    } catch (error) {
      if (error instanceof LyricSourceError && error.kind === 'unavailable') {
        firstError ??= error;
        continue;
      }
      throw error;
    }
  }

  if (firstError) throw firstError;
  return [];
}

export async function loadCustomLrcSelection(selection, signal, {
  fetchImpl = (url, init) => fetch(url, init),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  config,
  requestBudget,
} = {}) {
  if (!config?.enabled) throw new LyricSourceError('unavailable', 'custom_lrc', 'config', 'Lyric source is disabled');
  const candidateId = selection?.candidate?.id;
  if (candidateId === undefined || candidateId === null || !String(candidateId)) {
    throw new LyricSourceError('invalid', 'custom_lrc', 'load', 'selection missing candidate id');
  }

  const providerMeta = createProviderMeta('custom_lrc', selection.candidate, selection);
  const url = new URL(config.downloadUrl);
  url.search = new URLSearchParams({ id: String(candidateId), lv: '1', kv: '1', tv: '1' });
  const request = () => fetchCustomLrcJson(fetchImpl, url.href, { stage: 'download-lyric', timeoutMs, signal, requestBudget });
  const preferred = async () => {
    url.searchParams.set('yv', '1');
    try {
      const data = await request();
      if (![400, 422].includes(data?.code)) return data;
    } catch (error) {
      if (![400, 422].includes(error?.httpStatus)) throw error;
    }
    // Some older compatible interfaces reject the optional word-lyrics parameter.
    url.searchParams.delete('yv');
    return request();
  };
  const lyricData = await preferred();

  if (lyricData?.code !== undefined && lyricData.code !== 200) {
    if (lyricData.code === 404) {
      throw new LyricSourceError('unavailable', 'custom_lrc', 'download-lyric', 'CustomLrc lyric not found');
    }
    throw new LyricSourceError('upstream', 'custom_lrc', 'download-lyric', `CustomLrc lyric returned code ${lyricData.code}`);
  }

  return parseCustomLrcLyricDocument(lyricData, { providerMeta: { ...providerMeta, translationLanguage: config.translationLanguage } });
}
