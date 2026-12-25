import {
  KUGOU_ANDROID_SALT,
  KUGOU_APPID,
  md5,
  signatureAndroidParams,
} from './crypto.js';
import {
  KUGOU_CLIENTVER,
  KUGOU_SOURCE_ID,
  KugouError,
  androidHeaders,
  buildUrl,
  cleanHash,
  extractKugouSongSourceId,
  fetchJson,
  normalizeCoverRawUrl,
  normalizeKugouLanguage,
  stripEmTags,
  unixSeconds,
} from './client.js';
import { normalizeKugouCoverTarget } from './media.js';

export const ARTIST_ID_PREFIX = 'art_kugou_';
export const ALBUM_ID_PREFIX = 'alb_kugou_';
export const COVER_PROXY_PREFIX = '/media/covers/kugou';

const AUTH_ERROR_CODES = new Set([401]);
const OPENAPI_ROUTER = 'openapi.kugou.com';
const SEARCH_ROUTER = 'complexsearch.kugou.com';
const ALBUM_DETAIL_FIELDS = 'album_id,album_name,publish_date,sizable_cover,intro,language,is_publish,heat,type,quality,authors,exclusive,author_name,trans_param';

export function proxiedCoverUrl(rawCoverUrl) {
  if (!rawCoverUrl) return null;
  if (typeof rawCoverUrl === 'string') {
    const trimmed = rawCoverUrl.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith(`${COVER_PROXY_PREFIX}?`)) return trimmed;
    // Archived covers live in instance R2 as `cover/<key>` (or already
    // formatted `/media/covers/<key>` URLs) and must never be rejected by the
    // upstream KuGou cover-host whitelist.
    if (trimmed.startsWith('cover/')) {
      return `/media/covers/${encodeURIComponent(trimmed.slice('cover/'.length))}`;
    }
    if (trimmed.startsWith('/media/covers/')) return trimmed;
  }
  try {
    const normalized = normalizeKugouCoverTarget(rawCoverUrl);
    return `${COVER_PROXY_PREFIX}?url=${encodeURIComponent(normalized)}`;
  } catch {
    return null;
  }
}

export function parseYear(value) {
  const match = /^(\d{4})/u.exec(String(value ?? '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  return Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : null;
}

export function extractNumericCatalogId(idOrSourceId, prefix, label) {
  if (typeof idOrSourceId !== 'string') {
    throw new KugouError('INVALID_REQUEST', `Invalid KuGou ${label} ID`, 400);
  }
  const raw = idOrSourceId.startsWith(prefix) ? idOrSourceId.slice(prefix.length) : idOrSourceId;
  if (!/^\d+$/u.test(raw) || raw === '0') {
    throw new KugouError('INVALID_REQUEST', `Invalid KuGou ${label} ID`, 400);
  }
  return raw;
}

function checkGatewayStatus(json, label) {
  const status = Number(json?.status);
  const errCode = Number(json?.error_code ?? json?.errcode ?? 0);
  if (status !== 1 || errCode !== 0) {
    if (AUTH_ERROR_CODES.has(errCode)) {
      throw new KugouError('SOURCE_AUTH_EXPIRED', 'KuGou authorization has expired', 503);
    }
    throw new KugouError(
      'SOURCE_UNAVAILABLE',
      `${label} failed (status=${Number.isFinite(status) ? status : 'unknown'}, error_code=${Number.isFinite(errCode) ? errCode : 'unknown'})`,
      502,
    );
  }
}

function buildCommonAndroidParams(dfid, mid, clienttime, extra = {}) {
  return {
    dfid: String(dfid || '-'),
    mid: String(mid || ''),
    uuid: '-',
    appid: KUGOU_APPID,
    clientver: KUGOU_CLIENTVER,
    clienttime,
    ...extra,
  };
}

function extractValidId(value) {
  if (value === undefined || value === null) return null;
  const str = String(value).trim();
  return str && str !== '0' ? str : null;
}

function splitAuthorNames(rawName) {
  const cleaned = stripEmTags(rawName || '');
  if (!cleaned) return [];
  return cleaned
    .split(/[、/,&]/u)
    .map((part) => stripEmTags(part))
    .filter(Boolean);
}

export function backfillArtistIdOnSongs(songs, authorId, artistName) {
  const targetId = extractValidId(authorId);
  if (!targetId || !Array.isArray(songs)) return songs;
  const normalizedTarget = stripEmTags(artistName || '').toLowerCase();
  return songs.map((song) => {
    const currentArtists = Array.isArray(song.artists) ? song.artists : [];
    if (currentArtists.length === 0) {
      if (!normalizedTarget) return song;
      return {
        ...song,
        artists: [{ id: targetId, name: stripEmTags(artistName) }],
        artistDisplay: song.artistDisplay || stripEmTags(artistName),
      };
    }
    const updatedArtists = currentArtists.map((a) => {
      if (a.id) return a;
      const matchesName = normalizedTarget && a.name.toLowerCase() === normalizedTarget;
      if (matchesName || currentArtists.length === 1) {
        return { ...a, id: targetId };
      }
      return a;
    });
    return { ...song, artists: updatedArtists };
  });
}

export async function searchArtists(
  query,
  { dfid = '-', mid = '', page = 1, limit = 20, fetcher = fetch, signal } = {},
) {
  const keyword = String(query ?? '').trim();
  if (!keyword) {
    return { artists: [], total: 0, hasMore: false };
  }
  const safePage = Math.max(1, Number.parseInt(String(page), 10) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number.parseInt(String(limit), 10) || 20));
  const clienttime = unixSeconds();
  const params = buildCommonAndroidParams(dfid, mid, clienttime, {
    keyword,
    page: String(safePage),
    pagesize: String(safeLimit),
    platform: 'AndroidFilter',
    iscorrection: '1',
    albumhide: '0',
    nocollect: '0',
  });
  params.signature = signatureAndroidParams(params);

  const json = await fetchJson(
    fetcher,
    buildUrl('https://gateway.kugou.com/v1/search/author', params),
    {
      method: 'GET',
      headers: androidHeaders(mid, dfid || '-', clienttime, { 'x-router': SEARCH_ROUTER }),
      signal,
    },
    'KuGou artist search',
  );
  checkGatewayStatus(json, 'KuGou artist search');

  const lists = Array.isArray(json?.data?.lists) ? json.data.lists : [];
  const total = Number(json?.data?.total ?? lists.length) || 0;
  const artists = [];
  for (const item of lists) {
    if (!item || typeof item !== 'object') continue;
    const sourceId = extractValidId(item.AuthorId ?? item.author_id);
    const name = stripEmTags(item.AuthorName ?? item.author_name ?? '');
    if (!sourceId || !name) continue;
    const rawAvatar = item.Avatar || item.FirstFrameImage || item.sizable_avatar || '';
    artists.push({
      id: `${ARTIST_ID_PREFIX}${sourceId}`,
      source: KUGOU_SOURCE_ID,
      sourceId,
      name,
      coverUrl: proxiedCoverUrl(rawAvatar),
      songCount: Number(item.AudioCount ?? item.song_count ?? 0) || 0,
      albumCount: Number(item.AlbumCount ?? item.album_count ?? 0) || 0,
    });
  }

  return {
    artists,
    total,
    hasMore: safePage * safeLimit < total,
  };
}

export async function searchAlbums(
  query,
  { dfid = '-', mid = '', page = 1, limit = 20, fetcher = fetch, signal } = {},
) {
  const keyword = String(query ?? '').trim();
  if (!keyword) {
    return { albums: [], total: 0, hasMore: false };
  }
  const safePage = Math.max(1, Number.parseInt(String(page), 10) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number.parseInt(String(limit), 10) || 20));
  const clienttime = unixSeconds();
  const params = buildCommonAndroidParams(dfid, mid, clienttime, {
    keyword,
    page: String(safePage),
    pagesize: String(safeLimit),
    platform: 'AndroidFilter',
    iscorrection: '1',
    category: '1',
    sorttype: '0',
    searchsong: '0',
  });
  params.signature = signatureAndroidParams(params);

  const json = await fetchJson(
    fetcher,
    buildUrl('https://gateway.kugou.com/v1/search/album', params),
    {
      method: 'GET',
      headers: androidHeaders(mid, dfid || '-', clienttime, { 'x-router': SEARCH_ROUTER }),
      signal,
    },
    'KuGou album search',
  );
  checkGatewayStatus(json, 'KuGou album search');

  const lists = Array.isArray(json?.data?.lists) ? json.data.lists : [];
  const total = Number(json?.data?.total ?? lists.length) || 0;
  const albums = [];
  for (const item of lists) {
    if (!item || typeof item !== 'object') continue;
    const sourceId = extractValidId(item.albumid ?? item.album_id);
    const title = stripEmTags(item.albumname ?? item.album_name ?? '');
    if (!sourceId || !title) continue;

    // KuGou album search returns singerid="0"; real artist ID lives in singers[0].id or singerids[0].
    let primaryArtistSourceId = null;
    if (Array.isArray(item.singers)) {
      for (const s of item.singers) {
        const candidate = extractValidId(s?.id);
        if (candidate) {
          primaryArtistSourceId = candidate;
          break;
        }
      }
    }
    if (!primaryArtistSourceId && Array.isArray(item.singerids)) {
      for (const candidateRaw of item.singerids) {
        const candidate = extractValidId(candidateRaw);
        if (candidate) {
          primaryArtistSourceId = candidate;
          break;
        }
      }
    }
    if (!primaryArtistSourceId) {
      primaryArtistSourceId = extractValidId(item.singerid);
    }

    const artist = stripEmTags(
      item.singer
      || (Array.isArray(item.singers) ? item.singers.map((s) => stripEmTags(s?.name)).filter(Boolean).join(' / ') : ''),
    );

    albums.push({
      id: `${ALBUM_ID_PREFIX}${sourceId}`,
      source: KUGOU_SOURCE_ID,
      sourceId,
      title,
      artist,
      artistId: primaryArtistSourceId ? `${ARTIST_ID_PREFIX}${primaryArtistSourceId}` : null,
      year: parseYear(item.publish_time ?? item.publish_date),
      coverUrl: proxiedCoverUrl(item.img || item.sizable_cover || ''),
      trackCount: Number(item.songcount ?? item.song_count ?? 0) || 0,
    });
  }

  return {
    albums,
    total,
    hasMore: safePage * safeLimit < total,
  };
}

export async function fetchArtistInfo(
  authorId,
  { dfid = '-', mid = '', fetcher = fetch, signal } = {},
) {
  const clienttime = unixSeconds();
  const body = JSON.stringify({ author_id: String(authorId) });
  const params = buildCommonAndroidParams(dfid, mid, clienttime);
  params.signature = signatureAndroidParams(params, body);

  const json = await fetchJson(
    fetcher,
    buildUrl('https://gateway.kugou.com/kmr/v3/author', params),
    {
      method: 'POST',
      headers: androidHeaders(mid, dfid || '-', clienttime, {
        'Content-Type': 'application/json',
        'x-router': OPENAPI_ROUTER,
        'kg-tid': '36',
      }),
      body,
      signal,
    },
    'KuGou artist info',
  );
  checkGatewayStatus(json, 'KuGou artist info');

  const data = json?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const name = stripEmTags(data.author_name || '');
  if (!name) return null;

  return {
    sourceId: String(extractValidId(data.author_id) || authorId),
    name,
    coverUrl: proxiedCoverUrl(data.sizable_avatar || data.avatar || ''),
    songCount: Number(data.song_count ?? 0) || 0,
    albumCount: Number(data.album_count ?? 0) || 0,
  };
}

export async function fetchArtistSongs(
  authorId,
  { dfid = '-', mid = '', page = 1, limit = 20, artistName = '', fetcher = fetch, signal } = {},
) {
  const safePage = Math.max(1, Number.parseInt(String(page), 10) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number.parseInt(String(limit), 10) || 20));
  const clienttime = unixSeconds();
  const bodyObj = {
    appid: Number(KUGOU_APPID),
    clientver: Number(KUGOU_CLIENTVER),
    mid: String(mid || ''),
    clienttime: Number(clienttime),
    key: md5(`${KUGOU_APPID}${KUGOU_ANDROID_SALT}${KUGOU_CLIENTVER}${clienttime}`),
    author_id: String(authorId),
    page: safePage,
    pagesize: safeLimit,
    sort: 1,
    area_code: 'all',
  };
  const body = JSON.stringify(bodyObj);
  const params = buildCommonAndroidParams(dfid, mid, clienttime);
  params.signature = signatureAndroidParams(params, body);

  const json = await fetchJson(
    fetcher,
    buildUrl('https://gateway.kugou.com/kmr/v1/audio_group/author', params),
    {
      method: 'POST',
      headers: androidHeaders(mid, dfid || '-', clienttime, {
        'Content-Type': 'application/json',
        'x-router': OPENAPI_ROUTER,
        'kg-tid': '220',
      }),
      body,
      signal,
    },
    'KuGou artist songs',
  );
  checkGatewayStatus(json, 'KuGou artist songs');

  const rawList = Array.isArray(json?.data) ? json.data : [];
  const total = Number(json?.total ?? rawList.length) || 0;
  const songs = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const sourceId = extractKugouSongSourceId(item);
    const title = stripEmTags(item.audio_name || item.songname || '');
    if (!sourceId || !title) continue;

    const names = splitAuthorNames(item.author_name || '');
    const artists = names.map((name) => ({ id: null, name }));
    const rawMs = Number(
      item.timelength ?? item.timelength_128 ?? item.timelength_320 ?? item.timelength_flac ?? item.timelength_high ?? 0,
    );
    const durationSec = Number.isFinite(rawMs) && rawMs > 0 ? Math.round(rawMs / 1000) : null;
    const hashes = {
      '128': cleanHash(item.hash_128 || item.hash),
      '320': cleanHash(item.hash_320),
      flac: cleanHash(item.hash_flac),
      high: cleanHash(item.hash_high),
    };

    songs.push({
      sourceId,
      title,
      artists,
      artistDisplay: artists.map((a) => a.name).join(' / ') || stripEmTags(item.author_name || ''),
      albumId: extractValidId(item.album_id),
      albumName: stripEmTags(item.album_name || ''),
      durationSec,
      language: normalizeKugouLanguage(item.trans_param?.language ?? item.language),
      coverUrl: normalizeCoverRawUrl(item.trans_param?.union_cover || item.sizable_cover || item.img || ''),
      hashes,
      privilege: Number(item.privilege ?? 0) || 0,
      payType: Number(item.pay_type ?? 0) || 0,
    });
  }

  return {
    songs: backfillArtistIdOnSongs(songs, authorId, artistName),
    total,
    page: safePage,
    limit: safeLimit,
    hasMore: safePage * safeLimit < total,
  };
}

export async function fetchArtistAlbums(
  authorId,
  { dfid = '-', mid = '', page = 1, limit = 30, fetcher = fetch, signal } = {},
) {
  const safePage = Math.max(1, Number.parseInt(String(page), 10) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number.parseInt(String(limit), 10) || 30));
  const clienttime = unixSeconds();
  const body = JSON.stringify({
    author_id: String(authorId),
    page: safePage,
    pagesize: safeLimit,
    sort: 1,
    category: 1,
    area_code: 'all',
  });
  const params = buildCommonAndroidParams(dfid, mid, clienttime);
  params.signature = signatureAndroidParams(params, body);

  const json = await fetchJson(
    fetcher,
    buildUrl('https://gateway.kugou.com/kmr/v1/author/albums', params),
    {
      method: 'POST',
      headers: androidHeaders(mid, dfid || '-', clienttime, {
        'Content-Type': 'application/json',
        'x-router': OPENAPI_ROUTER,
        'kg-tid': '36',
      }),
      body,
      signal,
    },
    'KuGou artist albums',
  );
  checkGatewayStatus(json, 'KuGou artist albums');

  const rawList = Array.isArray(json?.data) ? json.data : [];
  const total = Number(json?.total ?? rawList.length) || 0;
  const albums = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const sourceId = extractValidId(item.album_id);
    const title = stripEmTags(item.album_name || '');
    if (!sourceId || !title) continue;

    const authors = Array.isArray(item.authors) ? item.authors : [];
    let primaryArtistSourceId = null;
    for (const a of authors) {
      const candidate = extractValidId(a?.author_id);
      if (candidate) {
        primaryArtistSourceId = candidate;
        break;
      }
    }
    if (!primaryArtistSourceId) primaryArtistSourceId = extractValidId(authorId);

    const artist = stripEmTags(
      item.author_name
      || authors.map((a) => stripEmTags(a?.author_name)).filter(Boolean).join(' / '),
    );

    // Use sizable_cover (not cover, which is only a filename).
    albums.push({
      id: `${ALBUM_ID_PREFIX}${sourceId}`,
      source: KUGOU_SOURCE_ID,
      sourceId,
      title,
      artist,
      artistId: primaryArtistSourceId ? `${ARTIST_ID_PREFIX}${primaryArtistSourceId}` : null,
      year: parseYear(item.publish_date ?? item.publish_time),
      coverUrl: proxiedCoverUrl(item.sizable_cover || ''),
    });
  }

  return {
    albums,
    total,
    page: safePage,
    limit: safeLimit,
    hasMore: safePage * safeLimit < total,
  };
}

export async function fetchAlbumInfo(
  albumId,
  { dfid = '-', mid = '', fetcher = fetch, signal } = {},
) {
  const clienttime = unixSeconds();
  const body = JSON.stringify({
    data: [{ album_id: String(albumId) }],
    is_buy: 0,
    fields: ALBUM_DETAIL_FIELDS,
  });
  const params = buildCommonAndroidParams(dfid, mid, clienttime);
  params.signature = signatureAndroidParams(params, body);

  const json = await fetchJson(
    fetcher,
    buildUrl('https://gateway.kugou.com/kmr/v2/albums', params),
    {
      method: 'POST',
      headers: androidHeaders(mid, dfid || '-', clienttime, {
        'Content-Type': 'application/json',
        'x-router': OPENAPI_ROUTER,
        'kg-tid': '255',
      }),
      body,
      signal,
    },
    'KuGou album info',
  );
  checkGatewayStatus(json, 'KuGou album info');

  // kmr/v2/albums returns data as an array; take data[0].
  const item = Array.isArray(json?.data) ? json.data[0] : (json?.data && typeof json.data === 'object' ? json.data : null);
  if (!item || typeof item !== 'object') return null;
  const title = stripEmTags(item.album_name || '');
  if (!title) return null;

  const authors = Array.isArray(item.authors) ? item.authors : [];
  let primaryArtistSourceId = null;
  for (const a of authors) {
    const candidate = extractValidId(a?.author_id);
    if (candidate) {
      primaryArtistSourceId = candidate;
      break;
    }
  }
  const artist = stripEmTags(
    item.author_name
    || authors.map((a) => stripEmTags(a?.author_name)).filter(Boolean).join(' / '),
  );

  return {
    sourceId: String(extractValidId(item.album_id) || albumId),
    title,
    artist,
    artistId: primaryArtistSourceId ? `${ARTIST_ID_PREFIX}${primaryArtistSourceId}` : null,
    year: parseYear(item.publish_date ?? item.publish_time),
    coverUrl: proxiedCoverUrl(item.sizable_cover || item.trans_param?.union_cover || ''),
  };
}

export async function fetchAlbumSongs(
  albumId,
  { dfid = '-', mid = '', page = 1, limit = 50, albumName = '', fetcher = fetch, signal } = {},
) {
  const safePage = Math.max(1, Number.parseInt(String(page), 10) || 1);
  // KuGou /v1/album_audio/lite rejects pagesize > 50 with error_code=20010.
  const safeLimit = Math.min(50, Math.max(1, Number.parseInt(String(limit), 10) || 50));
  const clienttime = unixSeconds();
  const body = JSON.stringify({
    album_id: String(albumId),
    is_buy: '',
    page: safePage,
    pagesize: safeLimit,
  });
  const params = buildCommonAndroidParams(dfid, mid, clienttime);
  params.signature = signatureAndroidParams(params, body);

  const json = await fetchJson(
    fetcher,
    buildUrl('https://gateway.kugou.com/v1/album_audio/lite', params),
    {
      method: 'POST',
      headers: androidHeaders(mid, dfid || '-', clienttime, {
        'Content-Type': 'application/json',
        'x-router': OPENAPI_ROUTER,
        'kg-tid': '255',
      }),
      body,
      signal,
    },
    'KuGou album songs',
  );
  checkGatewayStatus(json, 'KuGou album songs');

  const rawList = Array.isArray(json?.data?.songs) ? json.data.songs : [];
  const total = Number(json?.data?.total ?? rawList.length) || 0;
  const songs = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const base = item.base && typeof item.base === 'object' ? item.base : {};
    const audioInfo = item.audio_info && typeof item.audio_info === 'object' ? item.audio_info : {};
    const extend = item.extend && typeof item.extend === 'object' ? item.extend : {};

    const sourceId = extractKugouSongSourceId(item);
    const title = stripEmTags(base.audio_name || '');
    if (!sourceId || !title) continue;

    let artists = [];
    if (Array.isArray(item.authors) && item.authors.length > 0) {
      artists = item.authors
        .map((a) => ({
          id: extractValidId(a?.author_id),
          name: stripEmTags(a?.author_name || ''),
        }))
        .filter((a) => a.name);
    } else {
      artists = splitAuthorNames(base.author_name || '').map((name) => ({ id: null, name }));
    }

    const rawMs = Number(audioInfo.duration ?? audioInfo.duration_128 ?? audioInfo.timelength ?? 0);
    const durationSec = Number.isFinite(rawMs) && rawMs > 0 ? Math.round(rawMs / 1000) : null;
    const hashes = {
      '128': cleanHash(audioInfo.hash_128 || audioInfo.hash),
      '320': cleanHash(audioInfo.hash_320),
      flac: cleanHash(audioInfo.hash_flac),
      high: cleanHash(audioInfo.hash_high),
    };
    const discRaw = Number(extend.disc);
    const sortRaw = Number(extend.sort);
    const rawCover = item.album_info?.cover || item.trans_param?.union_cover || '';

    songs.push({
      sourceId,
      title,
      artists,
      artistDisplay: artists.map((a) => a.name).join(' / ') || stripEmTags(base.author_name || ''),
      albumId: extractValidId(base.album_id) || String(albumId),
      albumName: stripEmTags(item.album_info?.album_name || albumName || ''),
      durationSec,
      language: normalizeKugouLanguage(item.trans_param?.language ?? base.language ?? item.language),
      discNumber: Number.isInteger(discRaw) && discRaw > 0 ? discRaw : null,
      trackNumber: Number.isInteger(sortRaw) && sortRaw > 0 ? sortRaw : null,
      coverUrl: normalizeCoverRawUrl(rawCover),
      hashes,
      privilege: Number(item.copyright?.privilege ?? item.privilege ?? 0) || 0,
      payType: Number(item.deprecated?.pay_type ?? item.pay_type ?? 0) || 0,
    });
  }

  return {
    songs,
    total,
    page: safePage,
    limit: safeLimit,
    hasMore: safePage * safeLimit < total,
  };
}
