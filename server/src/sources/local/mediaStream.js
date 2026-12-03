const DEFAULT_MEDIA_PREFIX = 'media';

const securityHeaders = (extra = {}) => new Headers({
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  ...extra,
});

function denied(status, extraHeaders = {}) {
  return new Response(null, {
    status,
    headers: securityHeaders(extraHeaders),
  });
}

function resolveMediaPrefix(ctx) {
  const raw = ctx?.mediaPrefix !== undefined
    ? ctx.mediaPrefix
    : (ctx?.env?.MEDIA_PREFIX !== undefined ? ctx.env.MEDIA_PREFIX : DEFAULT_MEDIA_PREFIX);
  if (typeof raw !== 'string' || !raw || raw.length > 255 || raw !== raw.trim() || raw.startsWith('/') || raw.includes('\\')) {
    return null;
  }
  const segments = raw.split('/');
  if (segments.some((seg) => !seg || seg.length > 64 || seg === '.' || seg === '..' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(seg))) {
    return null;
  }
  return segments.join('/');
}

export function resolveLocalMediaKey(mediaRef, ctx) {
  if (typeof mediaRef !== 'string' || !mediaRef.trim()) return null;
  let rel = mediaRef.trim();
  if (rel.startsWith('/media/')) rel = rel.slice('/media/'.length);
  else if (rel.startsWith('/')) rel = rel.slice(1);

  const rawSegments = rel.split('/');
  if (rawSegments.some((s) => !s)) return null;

  let segments;
  try {
    segments = rawSegments.map(decodeURIComponent);
  } catch {
    return null;
  }
  if (segments.some((s) => s === '.' || s === '..' || /[/\\\u0000-\u001f\u007f]/u.test(s))) {
    return null;
  }
  const prefix = resolveMediaPrefix(ctx);
  if (!prefix) return null;

  const normalized = segments.join('/');
  const relative = normalized.startsWith(`${prefix}/`) ? normalized.slice(prefix.length + 1) : normalized;
  if (!/^(?:audio|video|cover)\/[^/]+$/u.test(relative)) return null;
  return `${prefix}/${relative}`;
}

export function normalizeStrongEtag(object) {
  if (object?.httpEtag) {
    const tag = String(object.httpEtag).trim();
    return tag.startsWith('W/') ? null : tag;
  }
  if (object?.etag) {
    const raw = String(object.etag).trim();
    if (!raw || raw.startsWith('W/')) return null;
    return raw.startsWith('"') && raw.endsWith('"') ? raw : `"${raw}"`;
  }
  return null;
}

function isStrongIfMatchSatisfied(ifMatchHeader, object) {
  const trimmed = String(ifMatchHeader || '').trim();
  if (!trimmed) return true;
  const objectTag = normalizeStrongEtag(object);
  if (!objectTag) return false;
  if (trimmed === '*') return true;

  // Split comma-separated entity-tags cleanly without breaking quoted commas.
  const candidates = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '"' && trimmed[i - 1] !== '\\') inQuotes = !inQuotes;
    if (ch === ',' && !inQuotes) {
      if (current.trim()) candidates.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) candidates.push(current.trim());

  return candidates.some((candidate) => !candidate.startsWith('W/') && candidate === objectTag);
}

/**
 * Parse a single HTTP `Range: bytes=...` header against a known object size.
 * Returns null if no valid single-range header is present, `{ unsatisfiable: true }` if invalid/OOB,
 * or `{ offset, length }` for a valid byte range.
 */
export function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/iu);
  if (!match) return null;
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return { unsatisfiable: true };
  if (!Number.isFinite(totalSize) || totalSize <= 0) return { unsatisfiable: true };

  if (!startStr) {
    const suffix = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return { unsatisfiable: true };
    const length = Math.min(suffix, totalSize);
    return { offset: totalSize - length, length };
  }

  const start = Number.parseInt(startStr, 10);
  if (!Number.isFinite(start) || start < 0 || start >= totalSize) {
    return { unsatisfiable: true };
  }

  if (!endStr) {
    return { offset: start, length: totalSize - start };
  }

  const end = Number.parseInt(endStr, 10);
  if (!Number.isFinite(end) || end < start) {
    return { unsatisfiable: true };
  }
  const clampedEnd = Math.min(end, totalSize - 1);
  return { offset: start, length: clampedEnd - start + 1 };
}

/**
 * Stream local audio/video media directly from private R2 MEDIA_BUCKET.
 * Strictly read-only: performs zero D1 reads or writes.
 */
export async function streamLocalMedia(ctx, trackRow, request) {
  const method = request?.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    return denied(405, { Allow: 'GET, HEAD' });
  }

  const bucket = ctx?.bucket || ctx?.env?.MEDIA_BUCKET;
  if (!bucket) return denied(503);

  const key = resolveLocalMediaKey(trackRow?.media_ref ?? trackRow?.mediaRef, ctx);
  if (!key) return denied(404);

  const ifMatch = request.headers.get('If-Match');
  const rangeHeader = method === 'GET' ? request.headers.get('Range') : null;

  let object;
  if (method === 'HEAD') {
    object = typeof bucket.head === 'function' ? await bucket.head(key) : await bucket.get(key);
    if (object && typeof bucket.head !== 'function') {
      await object.body?.cancel?.().catch(() => {});
    }
  } else {
    const getOptions = {};
    if (rangeHeader) getOptions.range = request.headers;
    if (ifMatch) getOptions.onlyIf = new Headers({ 'If-Match': ifMatch });
    object = await bucket.get(key, Object.keys(getOptions).length > 0 ? getOptions : undefined);
  }

  if (!object) return denied(404);

  if (ifMatch) {
    const missingBodyOnConditionalGet = method === 'GET' && !object.body;
    if (missingBodyOnConditionalGet || !isStrongIfMatchSatisfied(ifMatch, object)) {
      if (method === 'GET') await object.body?.cancel?.().catch(() => {});
      return denied(412);
    }
  }

  const headers = securityHeaders({
    'Accept-Ranges': 'bytes',
  });
  object.writeHttpMetadata?.(headers);
  if (!headers.has('Content-Type')) {
    const fallbackType = object.httpMetadata?.contentType || trackRow?.mime_type || 'application/octet-stream';
    headers.set('Content-Type', fallbackType);
  }
  // Never allow R2 metadata to relax the private response boundary.
  headers.set('Cache-Control', 'private, no-store');

  const strongEtag = normalizeStrongEtag(object);
  if (strongEtag) headers.set('ETag', strongEtag);

  const totalSize = Number.isFinite(Number(object.size)) ? Number(object.size) : null;

  if (method === 'HEAD') {
    if (totalSize !== null) headers.set('Content-Length', String(totalSize));
    return new Response(null, { status: 200, headers });
  }

  if (rangeHeader && totalSize !== null) {
    const parsedRange = parseByteRange(rangeHeader, totalSize);
    if (parsedRange?.unsatisfiable) {
      await object.body?.cancel?.().catch(() => {});
      return denied(416, { 'Content-Range': `bytes */${totalSize}` });
    }
    const r2Offset = Number(object.range?.offset);
    const r2Length = Number(object.range?.length);
    if (Number.isFinite(r2Offset) && Number.isFinite(r2Length) && r2Length > 0) {
      headers.set('Content-Range', `bytes ${r2Offset}-${r2Offset + r2Length - 1}/${totalSize}`);
      headers.set('Content-Length', String(r2Length));
      return new Response(object.body, { status: 206, headers });
    }
    if (parsedRange) {
      headers.set('Content-Range', `bytes ${parsedRange.offset}-${parsedRange.offset + parsedRange.length - 1}/${totalSize}`);
      headers.set('Content-Length', String(parsedRange.length));
      return new Response(object.body, { status: 206, headers });
    }
  }

  if (totalSize !== null) headers.set('Content-Length', String(totalSize));
  return new Response(object.body, { status: 200, headers });
}
