import { YTNodes } from 'youtubei.js/cf-worker';
import { createLyricDocument, isWholeLineMusicNote, splitYouTubeLyricInterludes } from '../../utils/lyricDocument.js';
import { safeText, YouTubeError } from './core.js';

// Same native response/request used by ytmusicapi's get_lyrics(timestamps=True).
export const MUSIC_LYRICS_CLIENT_VERSION = '7.21.50';

const milliseconds = value => (
  (typeof value === 'number' || (typeof value === 'string' && /^\d+$/u.test(value)))
  && Number.isSafeInteger(Number(value))
  && Number(value) >= 0
  && Number(value) <= 86400000
    ? Number(value)
    : null
);

export function normalizeNativeCueRange(row) {
  const start = milliseconds(row.cueRange?.startTimeMilliseconds);
  const end = milliseconds(row.cueRange?.endTimeMilliseconds);
  if (start === null || end === null || end < start) return null;
  return { time: start / 1000, endTime: end / 1000 };
}

export function normalizeTimedLyrics(response) {
  const data = response?.contents?.elementRenderer?.newElement?.type?.componentType?.model?.timedLyricsModel?.lyricsData;
  const raw = data?.timedLyricsData;
  if (!Array.isArray(raw) || !raw.length) return null;
  if (raw.length > 2000 || raw.some(line => typeof line?.lyricLine !== 'string' || line.lyricLine.length > 4000)) {
    throw new YouTubeError('YOUTUBE_LYRICS_TOO_LARGE', 502);
  }
  const text = raw.map(line => line.lyricLine).join('\n');
  if (text.length > 200000) throw new YouTubeError('YOUTUBE_LYRICS_TOO_LARGE', 502);
  if (!text.trim()) return null;

  const rows = raw.map(line => ({ text: line.lyricLine, range: normalizeNativeCueRange(line),
    note: isWholeLineMusicNote(line.lyricLine) }));
  const vocalRanges = rows.filter(line => !line.note).map(line => line.range);
  const timed = vocalRanges.every(Boolean) && vocalRanges.some(range => range.time > 0 || range.endTime > 0)
    && vocalRanges.every((range, i) => i === 0 || range.time >= vocalRanges[i - 1].time);
  const normalized = splitYouTubeLyricInterludes(rows.map(({ text, range, note }) => {
    const keepTiming = note ? range && range.endTime > range.time : timed;
    return keepTiming ? { text, ...range } : { text };
  }));
  if (!normalized.lines.some(line => line.text.trim() && !isWholeLineMusicNote(line.text))) return null;

  const document = createLyricDocument({
    source: 'youtube',
    format: timed ? 'lrc' : 'plain',
    lines: normalized.lines,
    interludes: normalized.interludes,
  });

  return {
    status: 'available',
    source: 'youtube',
    format: document.format,
    syncMode: document.syncMode,
    lines: document.lines,
    ...(document.interludes ? { interludes: document.interludes } : {}),
    text: document.lines.map(line => line.text).join('\n'),
    attribution: safeText(data.sourceMessage).slice(0, 2000),
  };
}

export async function fetchTimedLyrics(guest, mobile, id) {
  const next = await guest.actions.execute('/next', { videoId: id, client: 'YTMUSIC', parse: true });
  const tab = next.contents_memo?.getType(YTNodes.Tab)?.find(
    node => node.endpoint?.payload?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType === 'MUSIC_PAGE_TYPE_TRACK_LYRICS',
  );
  const browseId = tab?.endpoint?.payload?.browseId;
  if (typeof browseId !== 'string' || !/^MPLYt[\w-]{1,2040}$/u.test(browseId)) return null;
  const response = await mobile.actions.execute('/browse', { browseId, parse: false });
  return normalizeTimedLyrics(response.data);
}
