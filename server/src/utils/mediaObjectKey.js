export const DEFAULT_MEDIA_PREFIX = 'media';

export function mediaPrefix(env) {
  const raw = env?.MEDIA_PREFIX === undefined ? DEFAULT_MEDIA_PREFIX : env.MEDIA_PREFIX;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 255 || raw !== raw.trim() || raw.startsWith('/') || raw.includes('\\')) return null;
  const segments = raw.split('/');
  if (segments.some(segment => !segment || segment.length > 64 || segment === '.' || segment === '..' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(segment))) return null;
  return segments.join('/');
}

export const mediaObjectKey = (prefix, relativePath) => `${prefix}/${relativePath}`;

export function resolveMediaObjectKey(pathname, env) {
  if (!pathname.startsWith('/media/')) return null;
  const prefix = mediaPrefix(env);
  if (!prefix) return null;
  const rawSegments = pathname.slice('/media/'.length).split('/');
  if (rawSegments.some(segment => !segment)) return null;

  let segments;
  try { segments = rawSegments.map(decodeURIComponent); }
  catch { return null; }
  if (segments.some(segment => segment === '.' || segment === '..' || /[/\\\u0000-\u001f\u007f]/.test(segment))) return null;
  // Device mailboxes are read through the administrator/agent APIs.
  if (segments[0] === 'ingest-devices') return null;
  const key = `${prefix}/${segments.join('/')}`;
  return key.startsWith('users/') ? null : key;
}
