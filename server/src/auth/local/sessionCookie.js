export const NORMAL_SESSION_MS = 180 * 24 * 60 * 60 * 1000;
export const LIMITED_SESSION_MS = 15 * 60 * 1000;
export const SESSION_COOKIE = '__Host-ft_session';

const invalidInput = () => new TypeError('Invalid session cookie options');

export function sessionCookie(token, { secure = true, mode = 'normal', sameSite = 'Strict', expiresAt, now = Date.now() } = {}) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalidInput();
  if (mode !== 'normal' && mode !== 'must_change_password') throw invalidInput();
  if (!['Strict', 'None'].includes(sameSite) || (sameSite === 'None' && !secure)) throw invalidInput();
  const lifetime = mode === 'normal' ? NORMAL_SESSION_MS : LIMITED_SESSION_MS;
  const remaining = Number.isSafeInteger(expiresAt) ? Math.min(lifetime, Math.max(0, expiresAt - now)) : lifetime;
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${Math.floor(remaining / 1000)}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie({ secure = true, sameSite = 'Strict' } = {}) {
  if (!['Strict', 'None'].includes(sameSite) || (sameSite === 'None' && !secure)) throw invalidInput();
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function tokenFromCookie(cookieHeader) {
  if (typeof cookieHeader !== 'string') return null;
  const tokens = cookieHeader.split(';').map((part) => part.trim()).filter((part) => part.startsWith(`${SESSION_COOKIE}=`));
  if (tokens.length !== 1) return null;
  const token = tokens[0].slice(SESSION_COOKIE.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}
