const jpegFrames = new Set([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207]);

function jpegFrame(bytes, view) {
  for (let at = 2; at < bytes.length;) {
    if (bytes[at++] !== 255) return null;
    while (bytes[at] === 255) at += 1;
    const marker = bytes[at++];
    if (marker === 217 || marker === 218 || at + 2 > bytes.length) return null;
    if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
    const length = view.getUint16(at);
    if (length < 2 || at + length > bytes.length) return null;
    if (jpegFrames.has(marker) && length >= 8) {
      return { width: view.getUint16(at + 5), height: view.getUint16(at + 3) };
    }
    at += length;
  }
  return null;
}

function webpFrame(bytes, view, fourCC) {
  if (bytes.length < 20 || view.getUint32(4, true) + 8 !== bytes.length) return null;
  let bounds;
  let frame;
  for (let at = 12; at < bytes.length;) {
    if (at + 8 > bytes.length) return null;
    const kind = fourCC(at);
    const size = view.getUint32(at + 4, true);
    const start = at + 8;
    const end = start + size + size % 2;
    if (end > bytes.length || kind === 'ANIM' || kind === 'ANMF') return null;
    if (kind === 'VP8X') {
      if (bounds || size !== 10 || (bytes[start] & 2)) return null;
      const read24 = p => 1 + bytes[p] + (bytes[p + 1] << 8) + (bytes[p + 2] << 16);
      bounds = { width: read24(start + 4), height: read24(start + 7) };
    } else if (kind === 'VP8 ' || kind === 'VP8L') {
      if (frame) return null;
      if (kind === 'VP8 ' && size >= 10 && !(bytes[start] & 1)
        && bytes[start + 3] === 157 && bytes[start + 4] === 1 && bytes[start + 5] === 42) {
        frame = { width: view.getUint16(start + 6, true) & 16383, height: view.getUint16(start + 8, true) & 16383 };
      } else if (kind === 'VP8L' && size >= 5 && bytes[start] === 47) {
        const bits = view.getUint32(start + 1, true);
        frame = { width: (bits & 16383) + 1, height: ((bits >>> 14) & 16383) + 1 };
      } else return null;
    }
    at = end;
  }
  return !bounds || (bounds.width === frame?.width && bounds.height === frame?.height) ? frame ?? null : null;
}

export function artistPhotoHeaderDimensions(buffer, type) {
  if (buffer.byteLength < 2) return null;
  const view = new DataView(buffer);
  if (type === 'image/jpeg' && view.getUint16(0) === 0xffd8) return jpegFrame(new Uint8Array(buffer), view);
  if (type !== 'image/png' || buffer.byteLength < 33 || view.getUint32(0) !== 0x89504e47
    || view.getUint32(4) !== 0x0d0a1a0a || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export function artistPhotoDimensions(buffer, type) {
  // The media reader has already verified the signature and bounded body size.
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const fourCC = at => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (type === 'image/jpeg') return artistPhotoHeaderDimensions(buffer, type);
  if (type === 'image/webp') return webpFrame(bytes, view, fourCC);
  const dimensions = artistPhotoHeaderDimensions(buffer, type);
  if (!dimensions) return null;
  for (let at = 33; at + 12 <= bytes.length;) {
    const type = fourCC(at + 4);
    const size = view.getUint32(at);
    at += size + 12;
    if (at > bytes.length || type === 'acTL') return null;
    if (type === 'IEND') return size === 0 && at === bytes.length ? dimensions : null;
  }
  return null;
}
