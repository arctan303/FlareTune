// Private user artwork is never exposed through the shared /media namespace.
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const folders = { avatar: 'avatars', playlist: 'playlist-covers', chat: 'chat-images' };

export class UserImageError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

const fourCC = (b, offset) => String.fromCharCode(...b.subarray(offset, offset + 4));

// Only browser re-encoded, static WebP reaches R2. This verifies container,
// dimensions and disallows animation/metadata; it is not a pixel decoder.
export function inspectUserWebp(value, purpose) {
  const b = value instanceof Uint8Array ? value : new Uint8Array(value);
  if (!folders[purpose] || b.length < 20 || b.length > MAX_IMAGE_BYTES) throw new UserImageError('invalid_image');
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (fourCC(b, 0) !== 'RIFF' || fourCC(b, 8) !== 'WEBP' || view.getUint32(4, true) + 8 !== b.length) throw new UserImageError('invalid_image');
  let width = 0; let height = 0; let frame = false; let extended = null;
  for (let at = 12; at < b.length;) {
    if (at + 8 > b.length) throw new UserImageError('invalid_image');
    const type = fourCC(b, at); const length = view.getUint32(at + 4, true); const p = at + 8;
    const end = p + length + (length % 2);
    if (end > b.length || !['VP8 ', 'VP8L', 'VP8X', 'ALPH'].includes(type)) throw new UserImageError('invalid_image');
    if (type === 'VP8X') {
      if (extended || length !== 10 || (b[p] & ~16) || b[p + 1] || b[p + 2] || b[p + 3]) throw new UserImageError('invalid_image');
      extended = [1 + b[p + 4] + (b[p + 5] << 8) + (b[p + 6] << 16), 1 + b[p + 7] + (b[p + 8] << 8) + (b[p + 9] << 16)];
    } else if (type === 'VP8 ') {
      if (frame || length < 10 || (b[p] & 1) || b[p + 3] !== 157 || b[p + 4] !== 1 || b[p + 5] !== 42) throw new UserImageError('invalid_image');
      width = view.getUint16(p + 6, true) & 16383; height = view.getUint16(p + 8, true) & 16383; frame = true;
    } else if (type === 'VP8L') {
      if (frame || length < 5 || b[p] !== 47 || (b[p + 4] & 224)) throw new UserImageError('invalid_image');
      const bits = view.getUint32(p + 1, true);
      width = (bits & 16383) + 1; height = ((bits >>> 14) & 16383) + 1; frame = true;
    }
    at = end;
  }
  if (!frame || !width || !height || width > 2048 || height > 2048
    || (extended && (extended[0] !== width || extended[1] !== height))
    || (purpose === 'avatar' && (width !== 512 || height !== 512))
    || (purpose === 'playlist' && (width !== 1024 || height !== 1024))) throw new UserImageError('invalid_image');
  return { width, height, byteSize: b.length };
}

export async function readImageBody(request) {
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'image/webp') throw new UserImageError('invalid_image');
  const length = Number(request.headers.get('Content-Length'));
  if (length > MAX_IMAGE_BYTES) throw new UserImageError('image_too_large', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new UserImageError('invalid_image');
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > MAX_IMAGE_BYTES) { await reader.cancel(); throw new UserImageError('image_too_large', 413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}
