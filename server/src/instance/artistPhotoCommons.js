import { artistPhotoSourceHeaders, readArtistPhotoSourceJson as json } from './artistPhotoSourceHttp.js';

const ENTITY = /^Q[1-9][0-9]*$/u;
const MBID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const cleanText = (text, limit = 300) => String(text || '').replace(/<[^>]*>/gu, '').replace(/&amp;/gu, '&').trim().slice(0, limit);
const identity = value => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();

function webUrl(value, host) {
  if (typeof value !== 'string' || value.length > 1200) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === host && !url.port && !url.username && !url.password ? url : null;
  } catch { return null; }
}

export function commonsImageUrl(value) {
  const url = webUrl(value, 'upload.wikimedia.org') || webUrl(value, 'thumb.wikimedia.org');
  if (!url || !url.pathname.startsWith('/wikipedia/commons/')) return null;
  url.search = '';
  url.hash = '';
  return url;
}

const wikidata = (fetcher, params, signal) => json(fetcher, 'https://www.wikidata.org/w/api.php', { ...params, format: 'json' }, signal);
const claims = (entity, property) => (entity.claims?.[property] || []).filter(item => item.rank !== 'deprecated')
  .map(item => item.mainsnak?.datavalue?.value).filter(Boolean);

function languageOf(query) {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(query)) return 'ja';
  if (/\p{Script=Hangul}/u.test(query)) return 'ko';
  return /\p{Script=Han}/u.test(query) ? 'zh' : 'en';
}

function validLicense(metadata) {
  const name = cleanText(metadata?.LicenseShortName?.value, 80);
  const url = webUrl(metadata?.LicenseUrl?.value, 'creativecommons.org');
  if (url && /^\/(?:licenses\/(?:by|by-sa)\/(?:2\.0|2\.5|3\.0|4\.0)|publicdomain\/(?:zero|mark)\/1\.0)\/?$/u.test(url.pathname)) {
    return { license: name, licenseUrl: url.href };
  }
  if (name === 'Public domain') return { license: name, licenseUrl: null };
  return null;
}

function imagePhoto(info, entity, title, language) {
  if (!imageTypes.has(info?.mime)) return null;
  const original = commonsImageUrl(info.url);
  const thumb = commonsImageUrl(info.thumburl);
  const media = thumb || original;
  if (!media) return null;
  const width = thumb ? info.thumbwidth : info.width;
  const height = thumb ? info.thumbheight : info.height;
  if (![width, height].every(value => Number.isSafeInteger(value) && value >= 128 && value <= 6000)) return null;
  const license = validLicense(info.extmetadata);
  const credit = cleanText(info.extmetadata?.Artist?.value);
  if (!license || (/\/licenses\//u.test(license.licenseUrl || '') && !credit)) return null;
  const inventoriedPage = webUrl(info.descriptionurl, 'commons.wikimedia.org');
  const pageUrl = inventoriedPage?.href || `https://commons.wikimedia.org/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`;
  const entityName = entity.labels?.[language]?.value || entity.labels?.en?.value || entity.labels?.mul?.value || '';
  const description = cleanText(entity.descriptions?.[language]?.value || entity.descriptions?.en?.value);
  return { url: media.href, pageUrl, source: 'commons', credit, ...license, width, height,
    entityId: entity.id, entityName: cleanText(entityName), description };
}

const commonsImageInfo = Object.freeze({ action: 'query', prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata',
  iiextmetadatafilter: 'Artist|LicenseShortName|LicenseUrl', iiurlwidth: '1600', format: 'json', formatversion: '2' });

const commons = (fetcher, params, signal) => json(fetcher, 'https://commons.wikimedia.org/w/api.php', { ...commonsImageInfo, ...params }, signal);

function filePages(payload) {
  if (payload?.error || (payload?.query && !Array.isArray(payload.query.pages))) throw new Error('Artist image response unavailable');
  return payload?.query?.pages ?? [];
}

async function supportedByRecording(fetcher, entity, titles, signal) {
  const id = claims(entity, 'P434').find(value => typeof value === 'string' && MBID.test(value));
  if (!id || !titles.length) return false;
  const quote = title => `"${title.replace(/["\\]/gu, '\\$&')}"`;
  const query = `arid:${id} AND (${titles.map(title => `recording:${quote(title)}`).join(' OR ')})`;
  const timeout = AbortSignal.timeout(1400);
  const response = await json(fetcher, 'https://musicbrainz.org/ws/2/recording', { query, fmt: 'json', limit: '12' },
    signal ? AbortSignal.any([signal, timeout]) : timeout);
  const knownTitles = new Set(titles.map(identity));
  return (response.recordings || []).some(row => knownTitles.has(identity(row.title))
    && (row['artist-credit'] || []).some(credit => credit.artist?.id === id));
}

async function supportedByWikidataRecording(fetcher, entityId, titles, signal) {
  const outcomes = await Promise.allSettled(titles.map(async title => {
    const language = languageOf(title);
    const hits = await entrySearch(fetcher, title, language, signal);
    return hits.filter(item => [item.label, item.match?.text].some(label => identity(label) === identity(title)))
      .map(item => item.id).filter(id => ENTITY.test(id)).slice(0, 3);
  }));
  const ids = [...new Set(outcomes.flatMap(result => result.status === 'fulfilled' ? result.value : []))];
  if (ids.length) {
    const payload = await wikidata(fetcher, { action: 'wbgetentities', ids: ids.join('|'), props: 'claims' }, signal);
    if (ids.some(id => payload.entities?.[id] && claims(payload.entities[id], 'P175').some(performer => performer.id === entityId))) return true;
  }
  const rejected = outcomes.find(result => result.status === 'rejected');
  if (rejected) throw rejected.reason;
  return false;
}

async function corroboratesArtist(fetcher, entity, titles, albums, signal) {
  const stop = new AbortController();
  const evidenceSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const noMatch = Symbol('no matching work');
  const requireMatch = matched => {
    if (!matched) throw noMatch;
    return true;
  };
  try {
    return await Promise.any([
      supportedByRecording(fetcher, entity, titles, evidenceSignal).then(requireMatch),
      supportedByWikidataRecording(fetcher, entity.id, [...new Set([...titles, ...albums])], evidenceSignal).then(requireMatch),
    ]);
  } catch (error) {
    const failure = error.errors?.find(reason => reason !== noMatch);
    if (failure) throw failure;
    return false;
  } finally { stop.abort(); }
}

async function entrySearch(fetcher, query, language, signal) {
  const result = await wikidata(fetcher, { action: 'wbsearchentities', search: query, language, uselang: language, limit: '6', type: 'item' }, signal);
  if (!Array.isArray(result.search)) throw new Error('Artist identity response unavailable');
  return result.search;
}

export async function findCommonsArtistPhotos(fetcher, query, {
  titles = [], albums = [], exactEntityId, auto = false, signal, onPartialFailure,
} = {}) {
  const language = languageOf(query);
  const search = ENTITY.test(exactEntityId || '') ? [{ id: exactEntityId }] : await entrySearch(fetcher, query, language, signal);
  const ids = [...new Set(search.map(item => item.id).filter(id => ENTITY.test(id)))].slice(0, 6);
  if (!ids.length) return [];
  const payload = await wikidata(fetcher, { action: 'wbgetentities', ids: ids.join('|'), props: 'claims|labels|aliases|descriptions',
    languages: [...new Set([language, 'en', 'mul'])].join('|') }, signal);
  if (!payload.entities || typeof payload.entities !== 'object') throw new Error('Artist identity response unavailable');
  const exact = ids.map(id => payload.entities[id]).filter(entity => entity && (claims(entity, 'P18').length
    || claims(entity, 'P434').length || claims(entity, 'P373').length) && (exactEntityId === entity.id || [
    ...Object.values(entity.labels || {}), ...Object.values(entity.aliases || {}).flat(),
    ...search.filter(item => item.id === entity.id).map(item => ({ value: item.match?.text })),
  ].some(name => identity(name?.value) === identity(query))));
  if (auto) {
    if (exact.length !== 1) return [];
    if (exactEntityId !== exact[0].id && !await corroboratesArtist(fetcher, exact[0], titles, albums, signal)) return [];
  }
  const byTitle = new Map();
  for (const entity of exact) {
    for (const name of claims(entity, 'P18').slice(0, 2)) {
      if (typeof name !== 'string' || name.length > 300 || /[|\u0000-\u001f]/u.test(name)) continue;
      byTitle.set(`File:${name.replaceAll('_', ' ')}`, entity);
    }
  }
  const storedPictures = byTitle.size ? commons(fetcher, { titles: [...byTitle.keys()].join('|') }, signal)
    .then(result => filePages(result).flatMap(page => {
      const entity = byTitle.get(page.title);
      const photo = entity && imagePhoto(page.imageinfo?.[0], entity, page.title, language);
      return photo ? [photo] : [];
    })) : Promise.resolve([]);
  const depictPictures = exact.slice(0, 3).map(entity => commons(fetcher, { generator: 'search',
    gsrsearch: `haswbstatement:P180=${entity.id} filetype:bitmap`, gsrnamespace: '6', gsrlimit: '16' }, signal)
    .then(result => filePages(result).flatMap(page => {
      const photo = imagePhoto(page.imageinfo?.[0], entity, page.title, language);
      return photo ? [photo] : [];
    })));
  const outcomes = await Promise.allSettled([storedPictures, ...depictPictures]);
  const unique = new Map(outcomes.flatMap(result => result.status === 'fulfilled' ? result.value : []).map(photo => [photo.url, photo]));
  // A usable source is enough; a provider failure is not a definitive no-result.
  const failure = outcomes.find(result => result.status === 'rejected');
  if (!unique.size && failure) throw failure.reason;
  if (failure) onPartialFailure?.();
  return [...unique.values()];
}

export function downloadCommonsPhoto(fetcher, value, signal) {
  const url = commonsImageUrl(value);
  if (!url) throw new Error('Invalid artist photo source');
  return fetcher(url, { headers: artistPhotoSourceHeaders('image/jpeg,image/png,image/webp'), redirect: 'manual', signal });
}
