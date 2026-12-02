import { createLyricDocument, LYRIC_DOCUMENT_LIMITS } from './lyricDocument.js';

const hasTimeline = value => value !== undefined && value !== null && Number.isFinite(Number(value));
const shiftedTime = (value, seconds) => Math.max(0, Math.round((Number(value) + seconds) * 1000) / 1000);
const shiftedRangeTime = (value, seconds) => Math.min(LYRIC_DOCUMENT_LIMITS.maxTimeSeconds, shiftedTime(value, seconds));

export function applyLyricOffset(document, offsetMs) {
  const numericOffset = Number(offsetMs);
  if (!Number.isInteger(numericOffset) || numericOffset < -5000 || numericOffset > 5000) {
    throw new RangeError('lyric offset must be an integer between -5000 and 5000 milliseconds');
  }
  if (!document || numericOffset === 0) return createLyricDocument(document);
  const offsetSeconds = numericOffset / 1_000;
  const lines = document.lines.map((line) => {
    if (!hasTimeline(line.time)) return { ...line };
    const time = shiftedTime(line.time, offsetSeconds);
    const shifted = { ...line, time };
    if (hasTimeline(line.endTime)) shifted.endTime = Math.max(time, shiftedTime(line.endTime, offsetSeconds));
    if (Array.isArray(line.words) && line.words.length > 0) {
      shifted.words = line.words.map((word) => {
        const startTime = Math.max(time, shiftedTime(word.startTime, offsetSeconds));
        return {
          ...word,
          startTime,
          endTime: Math.max(startTime, shiftedTime(word.endTime, offsetSeconds)),
        };
      });
      const lastWordEnd = Math.max(...shifted.words.map((word) => word.endTime));
      shifted.endTime = Math.max(shifted.endTime ?? time, lastWordEnd);
    }
    return shifted;
  });
  return createLyricDocument({
    source: document.source,
    format: document.format,
    lines,
    interludes: document.interludes?.map(({ time, endTime }) => ({
      time: shiftedRangeTime(time, offsetSeconds), endTime: shiftedRangeTime(endTime, offsetSeconds),
    })).filter(range => range.endTime > range.time),
    providerMeta: document.providerMeta,
  });
}
