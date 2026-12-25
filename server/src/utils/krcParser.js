import { LYRIC_DOCUMENT_LIMITS } from './lyricDocument.js';

const MAX_KRC_DECOMPRESSED_BYTES = 2_000_000;

export function parseKrcLines(krcText, { strict = false, onError } = {}) {
  const fail = (message) => {
    if (typeof onError === 'function') throw onError(message);
    throw new RangeError(message);
  };
  const text = String(krcText || '').replace(/\r\n?/gu, '\n');
  if (!text.trim() || text.length > MAX_KRC_DECOMPRESSED_BYTES) {
    if (strict) fail('KRC text is empty or exceeds safe size');
    return { lines: [], globalOffsetMs: 0, text };
  }
  const globalOffsetMatch = text.match(/^\[offset:([-+]?\d+)]/mi);
  const globalOffsetMs = globalOffsetMatch ? Number(globalOffsetMatch[1]) : 0;
  const lines = [];
  let wordCount = 0;

  for (const rawLine of text.split('\n')) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine || /^\[[A-Za-z][\w-]*:/u.test(trimmedLine)) continue;
    const structuralLine = rawLine.trimStart();
    const lineMatch = structuralLine.match(/^\[([^,\]]+),([^\]]+)\](.*)$/u);
    const looksTimed = /^\[[^\]]*,/u.test(trimmedLine) || /^\[\s*[-+]?\d/u.test(trimmedLine);
    if (!lineMatch) {
      if (strict && looksTimed) fail('KRC contains a malformed timed line');
      continue;
    }
    if (!/^\d+$/u.test(lineMatch[1]) || !/^\d+$/u.test(lineMatch[2])) {
      if (strict) fail('KRC contains an invalid timed line');
      continue;
    }
    const rawLineStartMs = Number(lineMatch[1]) + globalOffsetMs;
    const lineDurationMs = Number(lineMatch[2]);
    const payload = lineMatch[3];
    if (!Number.isSafeInteger(rawLineStartMs) || !Number.isSafeInteger(lineDurationMs) || lineDurationMs < 0) {
      if (strict) fail('KRC timed line is outside the valid range');
      continue;
    }
    // Clamp negative offsets near 0s instead of discarding or crashing the whole lyric file.
    const lineStartMs = Math.max(0, rawLineStartMs);

    const words = [];
    const tags = [...payload.matchAll(/<([^>]*)>/gu)];
    if (strict && (payload.includes('<') || payload.includes('>')) && tags.length === 0) {
      fail('KRC contains a malformed word tag');
    }
    if (strict && tags.length > 0 && payload.slice(0, tags[0].index).length > 0) {
      fail('KRC word timing does not cover the line prefix');
    }
    let validTags = true;
    for (let index = 0; index < tags.length; index += 1) {
      const match = tags[index];
      const fields = match[1].split(',');
      if (fields.length !== 3 || !/^\d+$/u.test(fields[0]) || !/^\d+$/u.test(fields[1]) || !/^\d+$/u.test(fields[2])) {
        if (strict) fail('KRC contains an invalid word tag');
        validTags = false;
        break;
      }
      const nextTagIndex = tags[index + 1]?.index ?? payload.length;
      const wordText = payload.slice(match.index + match[0].length, nextTagIndex);
      if (strict && (wordText.includes('<') || wordText.includes('>'))) {
        fail('KRC contains a malformed word boundary');
      }
      const startTime = (lineStartMs + Number(fields[0])) / 1_000;
      const endTime = startTime + (Number(fields[1]) / 1_000);
      words.push({ text: wordText, startTime, endTime });
      wordCount += 1;
      if (wordCount > LYRIC_DOCUMENT_LIMITS.maxWords) {
        if (strict) fail('KRC exceeds safe word count');
        return { lines, globalOffsetMs, text };
      }
    }
    const lineText = validTags && tags.length > 0
      ? words.map((word) => word.text).join('')
      : payload;
    lines.push({
      time: lineStartMs / 1_000,
      endTime: (lineStartMs + lineDurationMs) / 1_000,
      text: lineText,
      words: validTags && words.length > 0 ? words : [],
    });
    if (lines.length > LYRIC_DOCUMENT_LIMITS.maxLines) {
      if (strict) fail('KRC exceeds safe line count');
      break;
    }
  }
  if (strict && lines.length === 0) fail('KRC contains no timed lyric lines');
  return { lines, globalOffsetMs, text };
}
