import { SourceError } from '../registry.js';
import { isValidSongLanguage } from '../../utils/songLanguage.js';
import {
  KUGOU_APPID,
  aes256CbcDecryptHex,
  buildTokenRefreshBody,
  decryptRegisterDevResponse,
  encryptRegisterDevPayload,
  md5,
  signatureAndroidParams,
  signatureWebParams,
  signKey,
} from './crypto.js';

export const KUGOU_SOURCE_ID = 'kugou';
export const KUGOU_CLIENTVER = '20489';
export const KUGOU_PLAY_CLIENTVER = '11430';
export const KUGOU_QR_APPID = '1001';
export const KUGOU_QR_TXT_PREFIX = 'https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1005&';
// KuGou's `high` hash is Hi-Res and is intentionally outside the unified
// three-tier preference (standard / high / lossless). Only 16-bit FLAC and
// below are ever requested.
export const KUGOU_QUALITY_ORDER = Object.freeze(['flac', '320', '128']);

const ENCRYPTED_EXT_PATTERN = /\.(?:kgm|kgma|vpr|ncm)$/iu;
// 20010/20018/20019/20020 in KuGou v5/url indicate VIP/paid/copyright restriction, NOT expired auth.
const AUTH_ERROR_CODES = new Set([401]);
const RESTRICTED_ERROR_CODES = new Set([20010, 20018, 20019, 20020]);
const TOKEN_REFRESH_AUTH_ERROR_CODES = new Set([401, 20017, 20018]);

export class KugouError extends SourceError {
  constructor(code, message, status = 502, details = undefined) {
    super(code, message, status, details);
    this.name = 'KugouError';
  }
}

export function unixSeconds() {
  return String(Math.floor(Date.now() / 1000));
}

export function buildUrl(base, params) {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  return url.href;
}

export async function fetchJson(fetcher, url, init = {}, label = 'KuGou upstream') {
  let response;
  try {
    response = await fetcher(url, init);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new KugouError('SOURCE_UNAVAILABLE', `${label} request failed`, 502);
  }
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    throw new KugouError('SOURCE_UNAVAILABLE', `${label} returned HTTP ${response.status}`, 502);
  }
  try {
    return await response.json();
  } catch {
    throw new KugouError('SOURCE_UNAVAILABLE', `${label} returned invalid JSON`, 502);
  }
}

export function cleanHash(value) {
  const str = typeof value === 'string' ? value.trim() : '';
  return /^[0-9a-fA-F]{32}$/u.test(str) ? str.toLowerCase() : '';
}

export const KUGOU_ANDROID_UA = 'Android15-1070-11083-46-0-DiscoveryDRMV2-wifi';

export function androidHeaders(mid, dfid, clienttime, extra = {}) {
  return {
    'User-Agent': KUGOU_ANDROID_UA,
    dfid: String(dfid || '-'),
    mid: String(mid || ''),
    clienttime: String(clienttime),
    'kg-rc': '1',
    'kg-thash': '5d816a0',
    'kg-rec': '1',
    'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F',
    ...extra,
  };
}

export function normalizeCoverRawUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let url = raw.trim().replace(/\{size\}/giu, '400');
  if (url.startsWith('http://')) url = `https://${url.slice(7)}`;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function extractHashes(item) {
  const hashes = {
    '128': cleanHash(item.FileHash || item.hash_128 || item.Hash || item.hash),
    '320': cleanHash(item.HQFileHash || item.hash_320),
    flac: cleanHash(item.SQFileHash || item.hash_flac),
    high: cleanHash(item.ResFileHash || item.hash_high || item.HashHiRes),
  };
  if (Array.isArray(item.relate_goods)) {
    for (const good of item.relate_goods) {
      const h = cleanHash(good?.hash);
      if (!h) continue;
      const lvl = Number(good?.level);
      if (lvl === 2 && !hashes['128']) hashes['128'] = h;
      else if (lvl === 4 && !hashes['320']) hashes['320'] = h;
      else if (lvl === 5 && !hashes.flac) hashes.flac = h;
      else if (lvl >= 6 && !hashes.high) hashes.high = h;
    }
  }
  return hashes;
}

const KUGOU_LANGUAGE_WHITELIST = Object.freeze({
  国语: 'zh',
  普通话: 'zh',
  中文: 'zh',
  华语: 'zh',
  汉语: 'zh',
  粤语: 'yue',
  广东话: 'yue',
  英语: 'en',
  英文: 'en',
  日语: 'ja',
  日文: 'ja',
  韩语: 'ko',
  韩文: 'ko',
  纯音乐: 'instrumental',
  伴奏: 'instrumental',
  器乐: 'instrumental',
  轻音乐: 'instrumental',
  俄语: 'ru',
  俄文: 'ru',
  西班牙语: 'es',
  西语: 'es',
  法语: 'fr',
  法文: 'fr',
  德语: 'de',
  德文: 'de',
  瑞典语: 'sv',
  越南语: 'vi',
  越语: 'vi',
  意大利语: 'it',
  意语: 'it',
  泰语: 'th',
  葡萄牙语: 'pt',
  葡语: 'pt',
});

const KUGOU_LANGUAGE_UNKNOWN = new Set([
  '未知',
  '暂无',
  '不详',
  '无',
  'unknown',
  'none',
  'null',
  'und',
  'zxx',
]);

export function normalizeKugouLanguage(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (KUGOU_LANGUAGE_UNKNOWN.has(lower)) return null;
  if (Object.hasOwn(KUGOU_LANGUAGE_WHITELIST, trimmed)) {
    return KUGOU_LANGUAGE_WHITELIST[trimmed];
  }
  if (isValidSongLanguage(lower)) {
    return lower;
  }
  return 'other';
}

export function stripEmTags(value) {
  return String(value ?? '').replace(/<\/?em\b[^>]*>/giu, '').trim();
}

function extractArtists(item) {
  if (Array.isArray(item.Singers) && item.Singers.length > 0) {
    return item.Singers
      .map((s) => ({
        id: s?.id != null && String(s.id) !== '0' ? String(s.id) : null,
        name: stripEmTags(s?.name || ''),
      }))
      .filter((s) => s.name);
  }
  const rawName = stripEmTags(item.SingerName || item.singername || '');
  if (!rawName) return [];
  return rawName
    .split(/[、/,&]/u)
    .map((name) => ({ id: null, name: stripEmTags(name) }))
    .filter((s) => s.name);
}

export function extractValidId(value) {
  if (value === undefined || value === null) return null;
  const str = String(value).trim();
  return str && str !== '0' ? str : null;
}

export function extractKugouSongSourceId(item) {
  if (!item || typeof item !== 'object') return null;
  const base = item.base && typeof item.base === 'object' ? item.base : item;
  const audio = item.audio_info && typeof item.audio_info === 'object' ? item.audio_info : {};
  const candidates = [
    base.album_audio_id, base.AlbumAudioId,
    base.MixSongID, base.mixsongid,
    base.audio_id, base.audioId,
    audio.hash_128, base.hash_128,
    base.hash, audio.hash,
    base.FileHash, audio.FileHash,
    base.Hash, audio.Hash,
  ];
  for (const value of candidates) {
    const id = extractValidId(value);
    if (id) return /^[0-9a-fA-F]{32}$/u.test(id) ? id.toLowerCase() : id;
  }
  return null;
}

export function normalizeSearchSong(item) {
  if (!item || typeof item !== 'object') return null;
  const sourceId = extractKugouSongSourceId(item);
  if (!sourceId) return null;

  const hashes = extractHashes(item);
  const artists = extractArtists(item);
  const title = stripEmTags(item.SongName || item.songname || item.OriSongName || item.name || item.FileName || '');
  if (!title) return null;

  const albumIdRaw = item.AlbumID ?? item.album_id ?? item.albumid ?? '';
  const albumId = albumIdRaw && String(albumIdRaw) !== '0' ? String(albumIdRaw) : null;
  const albumName = stripEmTags(item.AlbumName || item.album_name || item.albumname || '');
  const durationSec = Number(item.Duration ?? item.duration ?? item.info?.duration ?? 0);
  const rawCover = item.Image || item.img || item.trans_param?.union_cover || item.album_cover || item.info?.image || '';
  const language = normalizeKugouLanguage(item.trans_param?.language ?? item.info?.language ?? item.language);

  return {
    sourceId,
    title,
    artists,
    artistDisplay: artists.map((a) => a.name).join(' / ') || stripEmTags(item.SingerName || item.singername || ''),
    albumId,
    albumName,
    durationSec: Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec) : null,
    language,
    coverUrl: normalizeCoverRawUrl(rawCover),
    hashes,
    privilege: Number(item.Privilege ?? item.privilege ?? 0),
    payType: Number(item.PayType ?? item.pay_type ?? 0),
  };
}

export async function registerDev(guid, mid, { fetcher = fetch, signal } = {}) {
  const clienttime = unixSeconds();
  const payloadObj = {
    availableRamSize: 4983533568,
    availableRomSize: 48114719,
    availableSDSize: 48114717,
    basebandVer: '',
    batteryLevel: 100,
    batteryStatus: 3,
    brand: 'Redmi',
    buildSerial: 'unknown',
    device: 'marble',
    imei: String(guid),
    imsi: '',
    manufacturer: 'Xiaomi',
    uuid: String(guid),
    accelerometer: false,
    accelerometerValue: '',
    gravity: false,
    gravityValue: '',
    gyroscope: false,
    gyroscopeValue: '',
    light: false,
    lightValue: '',
    magnetic: false,
    magneticValue: '',
    orientation: false,
    orientationValue: '',
    pressure: false,
    pressureValue: '',
    step_counter: false,
    step_counterValue: '',
    temperature: false,
    temperatureValue: '',
  };
  const encrypted = await encryptRegisterDevPayload(payloadObj);
  const body = encrypted.bodyBase64;
  const params = {
    dfid: '-',
    mid: String(mid),
    uuid: '-',
    appid: KUGOU_APPID,
    clientver: KUGOU_CLIENTVER,
    clienttime,
    part: '1',
    platid: '1',
    p: encrypted.p,
  };
  params.signature = signatureAndroidParams(params, body);

  let response;
  try {
    response = await fetcher(
      buildUrl('https://userservice.kugou.com/risk/v3/r_register_dev', params),
      {
        method: 'POST',
        headers: androidHeaders(mid, '-', clienttime, { 'Content-Type': 'text/plain;charset=UTF-8' }),
        body,
        signal,
      },
    );
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new KugouError('SOURCE_UNAVAILABLE', 'KuGou device registration request failed', 502);
  }
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    throw new KugouError('SOURCE_UNAVAILABLE', `KuGou device registration returned HTTP ${response.status}`, 502);
  }

  const rawBytes = new Uint8Array(await response.arrayBuffer());
  let json = null;
  try {
    json = await decryptRegisterDevResponse(rawBytes, encrypted.aesKey);
  } catch {
    try {
      json = JSON.parse(new TextDecoder('utf-8').decode(rawBytes));
    } catch {
      throw new KugouError('SOURCE_UNAVAILABLE', 'KuGou device registration returned unreadable payload', 502);
    }
  }

  const dfid = json?.data?.dfid || json?.dfid;
  if (typeof dfid !== 'string' || !dfid.trim()) {
    throw new KugouError('SOURCE_UNAVAILABLE', 'KuGou device registration did not return dfid', 502);
  }
  return { dfid: dfid.trim(), mid: String(mid), guid: String(guid) };
}

export async function startQrLogin(dfid, mid, { fetcher = fetch, signal } = {}) {
  const clienttime = unixSeconds();
  const params = {
    dfid: String(dfid),
    mid: String(mid),
    uuid: '-',
    appid: KUGOU_QR_APPID,
    clientver: KUGOU_CLIENTVER,
    clienttime,
    type: '1',
    plat: '4',
    qrcode_txt: KUGOU_QR_TXT_PREFIX,
    srcappid: '2919',
  };
  params.signature = signatureWebParams(params);

  const json = await fetchJson(
    fetcher,
    buildUrl('https://login-user.kugou.com/v2/qrcode', params),
    { method: 'GET', headers: androidHeaders(mid, dfid, clienttime), signal },
    'KuGou QR start',
  );
  const key = json?.data?.qrcode || json?.qrcode;
  if (typeof key !== 'string' || !key.trim()) {
    throw new KugouError('SOURCE_UNAVAILABLE', 'KuGou QR login start failed', 502);
  }
  const cleanKey = key.trim();
  const qrcodeUrl = `${KUGOU_QR_TXT_PREFIX}qrcode=${encodeURIComponent(cleanKey)}`;
  return { key: cleanKey, qrcodeUrl, expiresInSec: 180 };
}

export async function checkQrLogin(qrcodeKey, dfid, mid, { fetcher = fetch, signal } = {}) {
  const clienttime = unixSeconds();
  const params = {
    dfid: String(dfid),
    mid: String(mid),
    uuid: '-',
    appid: KUGOU_APPID,
    clientver: KUGOU_CLIENTVER,
    clienttime,
    plat: '4',
    qrcode: String(qrcodeKey),
    srcappid: '2919',
  };
  params.signature = signatureWebParams(params);

  const json = await fetchJson(
    fetcher,
    buildUrl('https://login-user.kugou.com/v2/get_userinfo_qrcode', params),
    { method: 'GET', headers: androidHeaders(mid, dfid, clienttime), signal },
    'KuGou QR poll',
  );
  const data = json?.data ?? json ?? {};
  const status = Number(data.status);
  return {
    status: Number.isFinite(status) ? status : 0,
    userid: data.userid != null ? String(data.userid) : '',
    token: typeof data.token === 'string' ? data.token : '',
    nickname: typeof data.nickname === 'string' ? data.nickname : '',
    vipType: Number(data.vip_type ?? data.vipType ?? 0) || 0,
  };
}

export async function refreshAuthToken(credentials, { fetcher = fetch, signal, now = Date.now, tempKey = null } = {}) {
  if (!credentials?.userid || !credentials?.token) {
    throw new KugouError('SOURCE_AUTH_REQUIRED', 'KuGou credentials are required to refresh token', 401);
  }
  const nowMs = typeof now === 'function' ? Number(now()) : Number(now);
  const effectiveNow = Number.isFinite(nowMs) ? Math.floor(nowMs) : Date.now();
  const clienttime = String(Math.floor(effectiveNow / 1000));
  const dfid = String(credentials.dfid || '-');
  const mid = String(credentials.mid || '');
  const { body: bodyObj, tempKey: resolvedTempKey } = await buildTokenRefreshBody({
    dfid,
    userid: credentials.userid,
    token: credentials.token,
    nowMs: effectiveNow,
    tempKey,
  });
  const body = JSON.stringify(bodyObj);
  const params = {
    dfid,
    mid,
    uuid: '-',
    appid: KUGOU_APPID,
    clientver: KUGOU_CLIENTVER,
    clienttime,
  };
  params.signature = signatureAndroidParams(params, body);

  const json = await fetchJson(
    fetcher,
    buildUrl('https://gateway.kugou.com/v5/login_by_token', params),
    {
      method: 'POST',
      headers: androidHeaders(mid, dfid, clienttime, {
        'Content-Type': 'application/json',
        'x-router': 'login.user.kugou.com',
      }),
      body,
      signal,
    },
    'KuGou token refresh',
  );

  if (Number(json?.status) !== 1) {
    const errCode = Number(json?.error_code ?? json?.errcode ?? json?.err_code ?? 0);
    if (TOKEN_REFRESH_AUTH_ERROR_CODES.has(errCode)) {
      throw new KugouError(
        'SOURCE_AUTH_EXPIRED',
        `KuGou token refresh rejected (error_code=${errCode})`,
        503,
        { errCode },
      );
    }
    throw new KugouError(
      'SOURCE_UNAVAILABLE',
      `KuGou token refresh failed (error_code=${Number.isFinite(errCode) ? errCode : 'unknown'})`,
      502,
      errCode ? { errCode } : undefined,
    );
  }

  let data = json?.data && typeof json.data === 'object' ? { ...json.data } : {};
  if (typeof data.secu_params === 'string' && data.secu_params.trim()) {
    try {
      const tempMd5 = md5(resolvedTempKey);
      const decrypted = await aes256CbcDecryptHex(data.secu_params.trim(), tempMd5, tempMd5.slice(16, 32));
      const extra = JSON.parse(decrypted);
      if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
        data = { ...data, ...extra };
      }
    } catch {
      throw new KugouError('SOURCE_UNAVAILABLE', 'Failed to decrypt KuGou refreshed token payload', 502);
    }
  }

  const nextToken = typeof data.token === 'string' && data.token.trim()
    ? data.token.trim()
    : String(credentials.token);
  const nextUserid = data.userid != null && String(data.userid).trim() && String(data.userid).trim() !== '0'
    ? String(data.userid).trim()
    : String(credentials.userid);
  const nextVipType = Number(data.vip_type ?? data.vipType ?? credentials.vipType ?? 0) || 0;

  return {
    userid: nextUserid,
    token: nextToken,
    vipType: nextVipType,
    refreshedAt: new Date(effectiveNow).toISOString(),
  };
}

export async function searchSongs(
  query,
  { dfid = '-', mid = '', page = 1, limit = 20, fetcher = fetch, signal } = {},
) {
  const keyword = String(query ?? '').trim();
  if (!keyword) {
    return { songs: [], total: 0, page: 1, limit, hasMore: false };
  }
  const safePage = Math.max(1, Number.parseInt(String(page), 10) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number.parseInt(String(limit), 10) || 20));

  const clienttime = unixSeconds();
  const params = {
    dfid: String(dfid || '-'),
    mid: String(mid),
    uuid: '-',
    appid: KUGOU_APPID,
    clientver: KUGOU_CLIENTVER,
    clienttime,
    keyword,
    page: String(safePage),
    pagesize: String(safeLimit),
    platform: 'AndroidFilter',
    iscorrection: '1',
    privilegefilter: '0',
    area_code: '1',
    dopicfull: '1',
  };
  params.signature = signatureAndroidParams(params);

  const json = await fetchJson(
    fetcher,
    buildUrl('https://gateway.kugou.com/v2/search/song', params),
    {
      method: 'GET',
      headers: androidHeaders(mid, dfid || '-', clienttime, {
        'x-router': 'complexsearch.kugou.com',
      }),
      signal,
    },
    'KuGou song search',
  );

  const status = Number(json?.status);
  const errCode = Number(json?.errcode ?? json?.error_code ?? 0);
  if (status !== 1 || errCode !== 0) {
    if (AUTH_ERROR_CODES.has(errCode)) {
      throw new KugouError('SOURCE_AUTH_EXPIRED', 'KuGou authorization has expired', 503);
    }
    throw new KugouError(
      'SOURCE_UNAVAILABLE',
      `KuGou song search failed (status=${Number.isFinite(status) ? status : 'unknown'}, errcode=${Number.isFinite(errCode) ? errCode : 'unknown'})`,
      502,
    );
  }

  const lists = Array.isArray(json?.data?.lists) ? json.data.lists : [];
  const total = Number(json?.data?.total ?? lists.length) || 0;
  const songs = lists.map(normalizeSearchSong).filter(Boolean);
  return {
    songs,
    total,
    page: safePage,
    limit: safeLimit,
    hasMore: safePage * safeLimit < total,
  };
}

export async function fetchTrackMetaBySourceId(
  sourceId,
  auth = {},
  { fetcher = fetch, signal } = {},
) {
  const cleanId = String(sourceId ?? '').trim();
  if (!cleanId) return null;
  const isNumeric = /^\d+$/u.test(cleanId);
  const isHash = /^[0-9a-f]{32}$/iu.test(cleanId);
  if (!isNumeric && !isHash) return null;

  const clienttime = unixSeconds();
  const resourceItem = isNumeric
    ? { album_audio_id: Number(cleanId), type: 'audio', id: 0, page_id: 0 }
    : { hash: cleanId.toLowerCase(), type: 'audio', id: 0, page_id: 0 };
  const bodyObj = {
    area_code: '1',
    appid: Number(KUGOU_APPID),
    behavior: 'play',
    clientver: Number(KUGOU_CLIENTVER),
    need_hash_offset: 1,
    relate: 1,
    resource: [resourceItem],
    token: String(auth?.token || ''),
    userid: String(auth?.userid || '0'),
  };
  const body = JSON.stringify(bodyObj);
  const params = {
    dfid: String(auth?.dfid || '-'),
    mid: String(auth?.mid || ''),
    uuid: '-',
    appid: KUGOU_APPID,
    clientver: KUGOU_CLIENTVER,
    clienttime,
  };
  params.signature = signatureAndroidParams(params, body);

  try {
    const json = await fetchJson(
      fetcher,
      buildUrl('https://gateway.kugou.com/v2/get_res_privilege/lite', params),
      {
        method: 'POST',
        headers: androidHeaders(auth?.mid || '', auth?.dfid || '-', clienttime, {
          'Content-Type': 'application/json',
          'x-router': 'media.store.kugou.com',
        }),
        body,
        signal,
      },
      'KuGou track metadata',
    );
    const list = Array.isArray(json?.data) ? json.data : [];
    const first = list[0];
    if (!first) return null;
    // v2/get_res_privilege/lite returns info.duration / timelength in milliseconds.
    const rawDurationMs = Number(first.info?.duration ?? first.timelength ?? 0);
    const durationSec = Number.isFinite(rawDurationMs) && rawDurationMs > 0
      ? Math.round(rawDurationMs / 1000)
      : undefined;
    const normalized = normalizeSearchSong({
      ...first,
      ...(durationSec !== undefined ? { Duration: durationSec } : {}),
      album_audio_id: first.album_audio_id ?? (isNumeric ? cleanId : undefined),
    });
    if (!normalized) return null;
    return { ...normalized, sourceId: cleanId };
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return null;
  }
}

export function qualityFallbackChain(preferredQuality = '320') {
  const index = KUGOU_QUALITY_ORDER.indexOf(preferredQuality);
  if (index < 0) throw new KugouError('INVALID_REQUEST', `Unsupported KuGou quality: ${preferredQuality}`, 400);
  return KUGOU_QUALITY_ORDER.slice(index);
}

function isEncryptedUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) return true;
    return ENCRYPTED_EXT_PATTERN.test(parsed.pathname);
  } catch {
    return true;
  }
}

function contentTypeForExt(extName) {
  switch (String(extName || '').toLowerCase()) {
    case 'flac':
      return 'audio/flac';
    case 'm4a':
    case 'aac':
      return 'audio/mp4';
    case 'ogg':
      return 'audio/ogg';
    case 'wav':
      return 'audio/wav';
    default:
      return 'audio/mpeg';
  }
}

export async function resolvePlayUrl(
  trackMeta,
  auth,
  preferredQuality = '320',
  { fetcher = fetch, signal } = {},
) {
  if (!auth?.token || !auth?.userid) {
    throw new KugouError('SOURCE_AUTH_REQUIRED', 'KuGou account login is required to play audio', 401);
  }
  const hashes = trackMeta?.hashes || {};
  const chain = qualityFallbackChain(preferredQuality);
  let sawEncryptedOrRestricted = false;
  let lastErrCode = 0;

  for (const quality of chain) {
    const hash = cleanHash(hashes[quality]);
    if (!hash) continue;

    const clienttime = unixSeconds();
    const params = {
      dfid: String(auth.dfid || '-'),
      mid: String(auth.mid || ''),
      uuid: '-',
      appid: KUGOU_APPID,
      clientver: KUGOU_PLAY_CLIENTVER,
      clienttime,
      album_id: String(trackMeta.albumId || '0'),
      area_code: '1',
      hash,
      ssa_flag: 'is_fromtrack',
      version: KUGOU_PLAY_CLIENTVER,
      page_id: '151369488',
      quality,
      album_audio_id: String(trackMeta.sourceId || '0'),
      behavior: 'play',
      pid: '2',
      cmd: '26',
      pidversion: '3001',
      IsFreePart: '0',
      ppage_id: '463467626,350369493,788954147',
      cdnBackup: '1',
      module: '',
      userid: String(auth.userid),
      token: String(auth.token),
      key: signKey(hash, { appid: KUGOU_APPID, mid: auth.mid || '', userid: auth.userid }),
    };
    params.signature = signatureAndroidParams(params);

    const json = await fetchJson(
      fetcher,
      buildUrl('https://gateway.kugou.com/v5/url', params),
      {
        method: 'GET',
        headers: androidHeaders(auth.mid || '', auth.dfid || '-', clienttime, {
          'x-router': 'trackercdn.kugou.com',
        }),
        signal,
      },
      'KuGou play URL',
    );

    const errCode = Number(json?.err_code ?? json?.error_code ?? json?.errcode ?? 0);
    const ekey = json?.ekey || json?.data?.ekey || '';
    const hasEkey = typeof ekey === 'string' && ekey.trim().length > 0;
    const urls = [
      ...(Array.isArray(json?.url) ? json.url : []),
      ...(Array.isArray(json?.backupUrl) ? json.backupUrl : []),
      ...(Array.isArray(json?.data?.url) ? json.data.url : []),
    ].filter((u) => typeof u === 'string' && u.trim());
    const playableUrl = !hasEkey ? urls.find((u) => !isEncryptedUrl(u)) : null;

    if (Number(json?.status) === 1 && playableUrl) {
      const extName = String(json?.extName || json?.data?.extName || (quality === 'flac' || quality === 'high' ? 'flac' : 'mp3'));
      return {
        url: playableUrl,
        quality,
        hash,
        extName,
        bitRate: Number(json?.bitRate ?? json?.data?.bitRate ?? 0) || null,
        fileSize: Number(json?.fileSize ?? json?.data?.fileSize ?? 0) || null,
        contentType: contentTypeForExt(extName),
      };
    }

    if (errCode) lastErrCode = errCode;
    const rawFailProcess = json?.fail_process ?? json?.data?.fail_process;
    const failProcess = String(rawFailProcess ?? '').toLowerCase();
    const numericFailProcess = Number(rawFailProcess);
    const isPrivilegeRestricted = RESTRICTED_ERROR_CODES.has(errCode)
      || Number(json?.status) === 2
      || Number(json?.priv_status) === 0
      || (Number.isFinite(numericFailProcess) && numericFailProcess > 0)
      || /(?:pkg|buy|vip|pay)/u.test(failProcess);

    if (!isPrivilegeRestricted && AUTH_ERROR_CODES.has(errCode)) {
      throw new KugouError('SOURCE_AUTH_EXPIRED', 'KuGou authorization has expired', 503, { errCode });
    }

    if (hasEkey || isPrivilegeRestricted || urls.length > 0) {
      sawEncryptedOrRestricted = true;
    }
    continue;
  }

  if (sawEncryptedOrRestricted) {
    throw new KugouError(
      'KUGOU_STREAM_ENCRYPTED_OR_RESTRICTED',
      'KuGou returned only encrypted or restricted streams for this track',
      403,
      lastErrCode ? { errCode: lastErrCode } : undefined,
    );
  }
  throw new KugouError(
    'SOURCE_UNAVAILABLE',
    'No playable KuGou audio stream available',
    404,
    lastErrCode ? { errCode: lastErrCode } : undefined,
  );
}

export async function fetchKrcLyrics(hash, durationMs, keyword, { fetcher = fetch, signal } = {}) {
  const cleanedHash = cleanHash(hash);
  const cleanKeyword = String(keyword || '').trim();
  const duration = Number.isFinite(durationMs) && durationMs > 0 ? String(Math.round(durationMs)) : '';

  const searchBestCandidate = async (candidateHash) => {
    const searchParams = {
      ver: '1',
      man: 'yes',
      client: 'mobi',
      keyword: cleanKeyword,
      duration,
      hash: candidateHash,
    };
    const searchJson = await fetchJson(
      fetcher,
      buildUrl('https://lyrics.kugou.com/search', searchParams),
      { method: 'GET', signal },
      'KuGou lyric search',
    );
    const candidates = Array.isArray(searchJson?.candidates) ? searchJson.candidates : [];
    return candidates.find((c) => c?.id && c?.accesskey) || null;
  };

  let best = await searchBestCandidate(cleanedHash);
  if (!best && cleanedHash && cleanKeyword) {
    best = await searchBestCandidate('');
  }
  if (!best) return null;

  const downloadParams = {
    ver: '1',
    client: 'pc',
    id: String(best.id),
    accesskey: String(best.accesskey),
    fmt: 'krc',
    charset: 'utf8',
  };
  const downloadJson = await fetchJson(
    fetcher,
    buildUrl('https://lyrics.kugou.com/download', downloadParams),
    { method: 'GET', signal },
    'KuGou lyric download',
  );
  if (typeof downloadJson?.content !== 'string' || !downloadJson.content) return null;

  return {
    content: downloadJson.content,
    fmt: String(downloadJson.fmt || 'krc'),
    candidate: best,
  };
}
