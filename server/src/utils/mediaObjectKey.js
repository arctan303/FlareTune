import { mediaPrefix } from '../services/adminMusicMedia.js';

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
