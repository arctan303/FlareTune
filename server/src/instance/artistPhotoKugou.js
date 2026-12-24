import { normalizeSearchText } from '../sources/normalize.js';
import { artistPhotoHeaderDimensions } from '../utils/artistPhotoDimensions.js';
import { artistPhotoSourceHeaders, readArtistPhotoSourceJson } from './artistPhotoSourceHttp.js';

const songSearch = 'https://songsearch.kugou.com/song_search_v2';
const authorImages = 'https://openapicdnretry.kugou.com/kmr/v1/author/extend';
const singerPage = 'https://pc.service.kugou.com/yueku/v9/singer/home';
const probeBytes = 65536;
const photoBytes = 8 * 1024 * 1024;

function kugouArtistId(value) {
  const id = typeof value === 'number' || typeof value === 'string' ? String(value) : '';
  return /^[1-9][0-9]{0,9}$/u.test(id) ? id : null;
}

function kugouImageUrl(value) {
  if (typeof value !== 'string' || value.length > 250) return null;
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.hostname !== 'singerimg.kugou.com'
      || url.username || url.password || url.port || url.search || url.hash
      || !/^\/(?:v2\/singer_portrait|uploadpic\/softimage)\/\d{8}\/[a-z0-9_-]+\.(?:jpe?g|png)$/iu.test(url.pathname)) return null;
    url.protocol = 'https:';
    return url;
  } catch { return null; }
}

async function searchSongs(fetcher, name, title, signal) {
  const result = await readArtistPhotoSourceJson(fetcher, songSearch, {
    keyword: title ? `${name} ${title}` : name, page: '1', pagesize: '8', platform: 'WebFilter',
  }, signal);
  if (result?.status !== 1 || !Array.isArray(result.data?.lists)) throw new Error('Kugou song search unavailable');
  const nameNorm = normalizeSearchText(name);
  const titleNorm = normalizeSearchText(title);
  const matches = result.data.lists.filter(row => row && (!title || [row.SongName, row.OriSongName]
    .some(value => typeof value === 'string' && normalizeSearchText(value) === titleNorm)));
  return new Set(matches.flatMap(row => Array.isArray(row.Singers) ? row.Singers : []).flatMap(singer => {
    const id = kugouArtistId(singer?.id);
    return id && typeof singer.name === 'string' && normalizeSearchText(singer.name) === nameNorm ? [id] : [];
  }));
}

async function resolveArtist(fetcher, name, titles, signal, auto) {
  if (!auto) {
    const matches = await searchSongs(fetcher, name, null, signal);
    return matches.size === 1 ? [...matches][0] : null;
  }
  const distinctTitles = [...new Map(titles.map(title => [normalizeSearchText(title), title])).values()].slice(0, 5);
  if (distinctTitles.length < 2) return null;
  const outcomes = await Promise.allSettled(distinctTitles.map(title => searchSongs(fetcher, name, title, signal)));
  const votes = new Map();
  for (const outcome of outcomes) {
    if (outcome.status !== 'fulfilled') continue;
    for (const id of outcome.value) votes.set(id, (votes.get(id) || 0) + Number(outcome.value.size === 1));
  }
  const [id, count] = [...votes][0] || [];
  if (votes.size === 1 && count >= 2) return id;
  if (outcomes.some(result => result.status === 'rejected')) throw new Error('Kugou identity lookup incomplete');
  return null;
}

async function getImage(fetcher, url, signal, range) {
  const headers = artistPhotoSourceHeaders('image/jpeg,image/png');
  if (range) headers.Range = `bytes=0-${probeBytes - 1}`;
  return fetcher(url, { headers, redirect: 'manual', signal });
}

async function probeImage(fetcher, url, signal) {
  const response = await getImage(fetcher, url, signal, true);
  const type = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  const size = response.status === 206
    ? Number(/^bytes 0-\d+\/(\d+)$/u.exec(response.headers.get('Content-Range') || '')?.[1]) : Number(response.headers.get('Content-Length'));
  if (!response.ok || !response.body || (response.status === 206 && !Number.isSafeInteger(size))) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Kugou image unavailable');
  }
  if (!['image/jpeg', 'image/png'].includes(type) || size > photoBytes) {
    await response.body.cancel().catch(() => {});
    return null;
  }
  const data = new Uint8Array(probeBytes);
  const reader = response.body.getReader();
  let length = 0;
  try {
    while (length < data.length) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, data.length - length);
      data.set(chunk, length);
      length += chunk.byteLength;
      const dimensions = artistPhotoHeaderDimensions(data.buffer.slice(0, length), type);
      if (dimensions) return dimensions;
    }
    return null;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function findKugouArtistPhotos(fetcher, name, { titles = [], exactArtistId, auto = false, signal, onPartialFailure } = {}) {
  const pinnedId = kugouArtistId(exactArtistId);
  const id = pinnedId || await resolveArtist(fetcher, name, titles, signal, auto);
  if (!id) return [];
  const payload = await readArtistPhotoSourceJson(fetcher, authorImages, {
    fields_pack: 'allimages', authorimg_type: '2,3', entity_id: id,
  }, signal);
  if (payload?.status !== 1 || !Array.isArray(payload.data)) throw new Error('Kugou artist photos unavailable');
  const author = payload.data.find(row => kugouArtistId(row?.base?.author_id) === id);
  const authorName = author?.base?.author_name;
  if (typeof authorName !== 'string' || authorName.length > 200 || (!pinnedId && normalizeSearchText(authorName) !== normalizeSearchText(name))) return [];
  // 部分歌手在酷狗没有官方写真集（extend 只返回 base.avatar），属于正常无图而非源故障。
  if (!Array.isArray(author.imgs)) return [];
  const pictures = author.imgs.flatMap(photo => {
    if (photo?.type !== 2 && photo?.type !== 3) return [];
    const url = kugouImageUrl(photo.file);
    return url ? [{ type: photo.type, url, date: url.pathname.split('/').at(-2) }] : [];
  });
  if (auto) pictures.sort((a, b) => b.type - a.type || b.date.localeCompare(a.date));
  const urls = new Map();
  for (const { url } of pictures) {
    urls.set(url.href, url);
    if (urls.size >= 6) break;
  }
  const outcomes = await Promise.allSettled([...urls.values()].map(async url => {
    const dimensions = await probeImage(fetcher, url, signal);
    if (!dimensions || dimensions.width < 128 || dimensions.height < 128 || dimensions.width > 6000 || dimensions.height > 6000
      || dimensions.width * dimensions.height > 20_000_000) return null;
    return { source: 'kugou', url: url.href, pageUrl: `${singerPage}/${id}-0-1-o.html`,
      entityId: id, entityName: authorName, ...dimensions };
  }));
  const photos = outcomes.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
  const failure = outcomes.find(result => result.status === 'rejected');
  if (failure && !photos.length) throw failure.reason;
  if (failure) onPartialFailure?.();
  return photos;
}

export function downloadKugouPhoto(fetcher, value, signal) {
  const url = kugouImageUrl(value);
  if (!url) throw new Error('Invalid Kugou artist photo');
  return getImage(fetcher, url, signal, false);
}
