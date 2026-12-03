import { Innertube, Log } from 'youtubei.js/cf-worker';
import { createYouTubeCache } from './cache.js';
import { digest, localeOf, YouTubeError } from './core.js';
import { validYouTubeCredentials } from './crypto.js';
import { MUSIC_LYRICS_CLIENT_VERSION } from './timed-lyrics.js';
import { MUSIC_IOS_PROFILE } from './native-translation.js';

Log.setLevel(Log.Level.NONE);

const guests = new Map();
const mobileGuests = new Map();
const iosGuests = new Map();
const sdkCreate = options => Innertube.create(options);

const UPSTREAM_HOSTS = new Set([
  'www.youtube.com',
  'music.youtube.com',
  'youtubei.googleapis.com',
  'oauth2.googleapis.com',
  'www.googleapis.com',
]);

const STRIPPED_HEADERS = ['cookie', 'x-flaretune-expected-account', 'x-forwarded-for', 'x-real-ip', 'cf-connecting-ip'];

function cleanHeaders(rawHeaders) {
  const headers = new Headers(rawHeaders);
  for (const name of STRIPPED_HEADERS) headers.delete(name);
  return headers;
}

export async function upstreamFetch(input, init = {}) {
  const target = new URL(input instanceof Request ? input.url : input);
  if (target.protocol !== 'https:' || target.port || target.username || target.password || !UPSTREAM_HOSTS.has(target.hostname)) {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'Disallowed YouTube upstream host');
  }
  const signal = init.signal || (input instanceof Request ? input.signal : null);
  const headers = cleanHeaders(init.headers || (input instanceof Request ? input.headers : undefined));
  const combinedSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
    : AbortSignal.timeout(15000);

  const response = await fetch(
    input instanceof Request ? input.url : input,
    {
      ...init,
      method: init.method || (input instanceof Request ? input.method : 'GET'),
      headers,
      credentials: 'omit',
      redirect: 'manual',
      signal: combinedSignal,
    },
  );
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'YouTube upstream redirected unexpectedly');
  }
  if (!response.ok && target.pathname.startsWith('/youtubei/v1/')) {
    await response.body?.cancel().catch(() => {});
    throw new YouTubeError('YOUTUBE_UPSTREAM_HTTP_' + response.status, response.status === 429 ? 429 : 503);
  }
  return response;
}

export async function mediaFetch(input, init = {}) {
  // Header-arrival timeout; must not abort an active audio stream after headers arrive.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const headers = cleanHeaders(init.headers);
  try {
    return await fetch(input, {
      ...init,
      headers,
      credentials: 'omit',
      signal: init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function credentialScope(credentials, epoch) {
  if (
    !validYouTubeCredentials(credentials)
    || !['string', 'number'].includes(typeof epoch)
    || String(epoch).length > 128
  ) {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'YouTube connection credentials are unavailable');
  }
  return digest(JSON.stringify([String(epoch), credentials.clientId, credentials.clientSecret, credentials.refreshToken]));
}

function extractOAuthHttpStatus(error) {
  const fromMessage = typeof error?.message === 'string'
    ? error.message.match(/^Failed to refresh access token: (400|401|403|429|5\d\d)$/)?.[1]
    : null;
  if (fromMessage) return Number(fromMessage);
  const raw = Number(error?.status ?? error?.response?.status);
  if ([400, 401, 403, 429].includes(raw) || (raw >= 500 && raw <= 599)) return raw;
  return null;
}

export async function signInNative(session, credentials, cached, { onAuthExpired } = {}) {
  const client = { client_id: credentials.clientId, client_secret: credentials.clientSecret };
  if (!cached) {
    try {
      session.oauth.client_id = client;
      session.oauth.oauth2_tokens = { refresh_token: credentials.refreshToken };
      await session.oauth.refreshAccessToken();
      cached = session.oauth.oauth2_tokens;
      if (
        typeof cached?.access_token !== 'string'
        || !cached.access_token
        || !Number.isFinite(Date.parse(cached.expiry_date))
      ) {
        throw new Error('Invalid refreshed token');
      }
    } catch (error) {
      if (error instanceof YouTubeError && error.code === 'SOURCE_AUTH_EXPIRED') throw error;
      const status = extractOAuthHttpStatus(error);
      if (status === 400 || status === 401 || status === 403) {
        await onAuthExpired?.({ status });
        throw new YouTubeError(
          'SOURCE_AUTH_EXPIRED',
          503,
          `YouTube Music OAuth refresh rejected with HTTP ${status}`,
          { upstreamStatus: status },
        );
      }
      throw new YouTubeError(
        status ? 'YOUTUBE_OAUTH_REFRESH_HTTP_' + status : 'YOUTUBE_OAUTH_REFRESH_FAILED',
        status === 429 ? 429 : 503,
      );
    }
  }
  try {
    await session.signIn({ ...cached, refresh_token: credentials.refreshToken, client });
  } catch {
    throw new YouTubeError('YOUTUBE_OAUTH_SESSION_FAILED', 503);
  }
  return session.oauth.oauth2_tokens;
}

export function createSessionManager({
  env,
  credentials,
  epoch,
  ctx,
  cache = createYouTubeCache(env),
  onAuthExpired,
  createSession = sdkCreate,
  fetchImpl = upstreamFetch,
}) {
  const guestWork = new Map();
  const mobileWork = new Map();
  const iosWork = new Map();
  const refreshing = new Map();

  const cachedSession = async (store, pending, key, load) => {
    if (createSession !== sdkCreate || fetchImpl !== upstreamFetch) return load();
    const hit = store.get(key);
    if (hit && hit.at > Date.now() - 600000) return hit.value;
    if (pending.has(key)) return pending.get(key);
    const work = load().then(value => {
      if (store.size >= 8) store.delete(store.keys().next().value);
      store.set(key, { at: Date.now(), value });
      return value;
    });
    pending.set(key, work);
    try {
      return await work;
    } finally {
      if (pending.get(key) === work) pending.delete(key);
    }
  };

  let scopePromise;
  const scope = () => (scopePromise ||= credentialScope(credentials, epoch));
  const tokenKey = async () => 'yt:token:' + await scope();

  const saveToken = async token => {
    const ttl = Math.floor((Date.parse(token.expiry_date) - Date.now()) / 1000) - 120;
    if (ttl >= 60 && typeof token.access_token === 'string') {
      await cache.set(
        await tokenKey(),
        { access_token: token.access_token, expiry_date: token.expiry_date, expiresAt: Date.parse(token.expiry_date) },
        ttl,
        ctx,
      );
    }
  };

  const handleAuthExpired = async info => {
    await cache.delete(await tokenKey().catch(() => '')).catch(() => {});
    if (typeof onAuthExpired === 'function') {
      await onAuthExpired(info);
    }
  };

  const sessionOptions = (hl, gl = 'US') => ({
    ...localeOf(hl, gl),
    retrieve_player: false,
    retrieve_innertube_config: false,
    enable_session_cache: false,
    generate_session_locally: false,
    fetch: fetchImpl,
  });

  const create = async options => {
    try {
      return await createSession(options);
    } catch {
      throw new YouTubeError('YOUTUBE_SESSION_UNAVAILABLE', 503);
    }
  };

  return {
    scope,
    tokenKey,
    async guest(hl = 'en', gl = 'US') {
      const options = sessionOptions(hl, gl);
      const key = JSON.stringify(localeOf(hl, gl));
      return cachedSession(guests, guestWork, key, () => create(options));
    },
    async musicMobile(hl = 'en', gl = 'US') {
      const key = JSON.stringify(localeOf(hl, gl));
      return cachedSession(mobileGuests, mobileWork, key, async () => {
        const web = await this.guest(hl, gl);
        const yt = await create({ ...sessionOptions(hl, gl), generate_session_locally: true, fail_fast: true });
        yt.session.context.client = {
          ...structuredClone(web.session.context.client),
          clientName: 'ANDROID_MUSIC',
          clientVersion: MUSIC_LYRICS_CLIENT_VERSION,
        };
        return yt;
      });
    },
    async musicIos(hl = 'en', gl = 'US') {
      const key = JSON.stringify(localeOf(hl, gl));
      return cachedSession(iosGuests, iosWork, key, async () => {
        const web = await this.guest(hl, gl);
        const yt = await create({ ...sessionOptions(hl, gl), generate_session_locally: true, fail_fast: true });
        yt.session.context.client = {
          ...structuredClone(web.session.context.client),
          ...MUSIC_IOS_PROFILE,
          hl,
          gl,
        };
        for (const field of ['browserName', 'browserVersion', 'configInfo']) {
          delete yt.session.context.client[field];
        }
        yt.session.user_agent = MUSIC_IOS_PROFILE.userAgent;
        return yt;
      });
    },
    async tv(hl = 'en', extra = {}) {
      const key = await tokenKey();
      const yt = await create({
        ...sessionOptions(hl),
        client_type: 'TVHTML5',
        ...extra,
        generate_session_locally: true,
        fail_fast: true,
      });

      let token = await cache.get(key);
      if (!token?.access_token || !(Date.parse(token.expiry_date) > Date.now() + 120000)) {
        token = null;
      }

      if (!token) {
        if (!refreshing.has(key)) {
          const work = signInNative(yt.session, credentials, null, { onAuthExpired: handleAuthExpired })
            .then(async active => {
              await saveToken(active).catch(() => {});
              return { access_token: active.access_token, expiry_date: active.expiry_date };
            })
            .finally(() => refreshing.delete(key));
          refreshing.set(key, work);
        }
        token = await refreshing.get(key);
      }

      await signInNative(yt.session, credentials, token, { onAuthExpired: handleAuthExpired });
      yt.session.on('update-credentials', ({ credentials: active }) => {
        if (!active) return;
        const task = saveToken(active).catch(() => {});
        if (ctx?.waitUntil) ctx.waitUntil(task);
      });
      return yt;
    },
  };
}
