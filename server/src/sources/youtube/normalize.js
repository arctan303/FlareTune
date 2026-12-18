import {
  ALBUM_ID_PREFIX,
  ARTIST_ID_PREFIX,
  TRACK_ID_PREFIX,
  YOUTUBE_SOURCE_ID,
  imageTarget,
  safeText,
} from './core.js';

const video = value => /^[\w-]{11}$/.test(value || '');
const artist = value => /^UC[\w-]{1,126}$/.test(value || '');
const album = value => /^MPREb_[\w-]{1,122}$/.test(value || '');

export const trackId = id => `${TRACK_ID_PREFIX}${id}`;
export const artistId = id => `${ARTIST_ID_PREFIX}${id}`;
export const albumId = id => `${ALBUM_ID_PREFIX}${id}`;
export const mediaUrlForTrack = id => `/media/tracks/${trackId(id)}`;
export const COVER_IMAGE_SIZE = 1200;

export const YOUTUBE_TRACK_CAPABILITIES = Object.freeze({
  stream: true,
  seek: true,
  cacheable: false,
  offline: false,
});

export const DEFAULT_AVAILABILITY = Object.freeze({
  status: 'available',
  reason: null,
});

export function highResolutionImageTarget(value) {
  const original = imageTarget(value);
  const url = new URL(original);
  if (!['lh3.googleusercontent.com', 'yt3.googleusercontent.com'].includes(url.hostname)) return original;
  const match = /=(?:w(\d+)-h(\d+)|s(\d+))(?=-|$)/.exec(url.pathname);
  if (!match) return original;
  const width = Number(match[1] || match[3]);
  const height = Number(match[2] || match[3]);
  const longest = Math.max(width, height);
  if (!Number.isFinite(longest) || width <= 0 || height <= 0 || longest >= COVER_IMAGE_SIZE) return original;
  const replacement = match[3]
    ? '=s' + COVER_IMAGE_SIZE
    : '=w' + Math.round((width * COVER_IMAGE_SIZE) / longest) + '-h' + Math.round((height * COVER_IMAGE_SIZE) / longest);
  url.pathname = url.pathname.replace(match[0], replacement);
  return url.href;
}

function coverImage(images, fallback = null) {
  const original = images.at(-1)?.url || fallback;
  if (!original) return null;
  try {
    const proxy = new URL(original, 'https://youtube-image.internal');
    if (proxy.pathname !== '/media/covers/youtube') return original;
    const target = proxy.searchParams.get('url');
    if (highResolutionImageTarget(target) === imageTarget(target)) return original;
    proxy.searchParams.set('size', String(COVER_IMAGE_SIZE));
    return proxy.pathname + proxy.search;
  } catch {
    return original;
  }
}

export function thumbnails(value) {
  const list = Array.isArray(value) ? value : value?.contents || [];
  return list
    .filter(x => typeof x?.url === 'string')
    .map(x => {
      try {
        return {
          url: '/media/covers/youtube?url=' + encodeURIComponent(imageTarget(x.url)),
          width: x.width,
          height: x.height,
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => (a.width || 0) * (a.height || 0) - (b.width || 0) * (b.height || 0));
}

function normalizeAvailability(availability) {
  const status = availability?.status || 'available';
  return {
    status,
    reason: availability?.reason ?? null,
  };
}

function songAlbum(node, fallback) {
  const parsedId = album(node.album?.id) ? node.album.id : null;
  const parsedTitle = safeText(node.album?.name);
  if (parsedId && parsedTitle) return { album: parsedTitle, albumId: albumId(parsedId) };
  // Artist shelves can put play counts between the artist and album columns.
  // The SDK only checks the second and third columns for album links.
  for (const column of node.flex_columns || []) {
    const run = column.title?.runs?.find(entry => {
      const id = entry.endpoint?.payload?.browseId;
      return (parsedId ? parsedId === id : album(id)) && safeText(entry.text);
    });
    if (run) return { album: safeText(run.text), albumId: albumId(run.endpoint.payload.browseId) };
  }
  return {
    album: parsedTitle || fallback.album || '',
    albumId: parsedId ? albumId(parsedId) : fallback.albumId || null,
  };
}

export function toUnifiedTrackDTO(raw, availability = DEFAULT_AVAILABILITY) {
  if (!raw) return null;
  const vid = raw.sourceId && video(raw.sourceId)
    ? raw.sourceId
    : (typeof raw.id === 'string' && raw.id.startsWith(TRACK_ID_PREFIX) ? raw.id.slice(TRACK_ID_PREFIX.length) : null);
  if (!vid || !video(vid)) return null;

  return {
    id: trackId(vid),
    mediaType: 'audio',
    source: YOUTUBE_SOURCE_ID,
    sourceId: vid,
    recordingVersion: raw.recordingVersion || '',
    title: raw.title || '',
    artist: raw.artist || '',
    album: raw.album || '',
    artistId: raw.artistId || raw.artists?.[0]?.id || null,
    albumId: raw.albumId || null,
    trackNumber: raw.trackNumber ?? null,
    discNumber: raw.discNumber ?? null,
    duration: raw.duration ?? null,
    language: raw.language ?? null,
    coverUrl: raw.coverUrl ?? raw.cover_url ?? null,
    mediaUrl: mediaUrlForTrack(vid),
    capabilities: { ...YOUTUBE_TRACK_CAPABILITIES },
    availability: normalizeAvailability(availability),
    ...(Array.isArray(raw.artists) ? { artists: raw.artists } : {}),
    ...(raw.itemType !== undefined ? { itemType: raw.itemType } : {}),
  };
}

export function item(node, fallback = {}, availability = DEFAULT_AVAILABILITY) {
  if (!node) return null;
  const rawId = node.id || node.video_id || node.endpoint?.payload?.browseId || fallback.sourceId;
  const type = node.item_type || fallback.kind;
  const kind = video(rawId)
    ? 'song'
    : artist(rawId) || type === 'artist' || type === 'library_artist'
      ? 'artist'
      : album(rawId) || type === 'album'
        ? 'album'
        : 'unknown';

  if (kind === 'unknown' || (kind === 'artist' && !artist(rawId)) || (kind === 'album' && !album(rawId))) {
    return null;
  }

  const artists = (node.artists || node.authors || (node.author && typeof node.author === 'object' ? [node.author] : []))
    .map(a => ({
      id: artist(a.channel_id) ? artistId(a.channel_id) : null,
      sourceId: artist(a.channel_id) ? a.channel_id : null,
      name: a.name || '',
    }))
    .filter(a => a.name);

  const images = thumbnails(node.thumbnails || node.thumbnail || fallback.thumbnails);
  const title = safeText(node.title || node.name || fallback.title);
  const author = artists.map(a => a.name).join(' / ') || safeText(node.author) || fallback.artist || '';
  const cover = coverImage(images, fallback.coverUrl ?? fallback.cover_url ?? null);

  if (kind === 'song') {
    const duration = node.duration?.seconds ?? (typeof node.duration === 'number' ? node.duration : fallback.duration ?? null);
    return {
      kind: 'song',
      id: trackId(rawId),
      mediaType: 'audio',
      source: YOUTUBE_SOURCE_ID,
      sourceId: rawId,
      recordingVersion: '',
      title,
      artist: author,
      artists,
      ...songAlbum(node, fallback),
      artistId: artists.find(a => a.id)?.id || null,
      trackNumber: null,
      discNumber: null,
      duration,
      language: null,
      coverUrl: cover,
      mediaUrl: mediaUrlForTrack(rawId),
      capabilities: { ...YOUTUBE_TRACK_CAPABILITIES },
      availability: normalizeAvailability(availability),
      itemType: ['song', 'video', 'unknown'].includes(node.item_type) ? node.item_type : null,
    };
  }

  if (kind === 'artist') {
    return {
      kind: 'artist',
      id: artistId(rawId),
      source: YOUTUBE_SOURCE_ID,
      sourceId: rawId,
      name: title,
      coverUrl: cover,
      subtitle: safeText(node.subtitle),
    };
  }

  return {
    kind: 'album',
    id: albumId(rawId),
    source: YOUTUBE_SOURCE_ID,
    sourceId: rawId,
    title,
    artist: author,
    artists,
    artistId: artists.find(a => a.id)?.id || null,
    coverUrl: cover,
    subtitle: safeText(node.subtitle),
    year: node.year || null,
  };
}

export function shelf(section, availability = DEFAULT_AVAILABILITY) {
  return {
    title: safeText(section.title || section.header?.title),
    type: section.type,
    items: Array.from(section.contents || []).map(node => item(node, {}, availability)).filter(Boolean),
  };
}

export function searchResult(result, { filter = 'all', availability = DEFAULT_AVAILABILITY } = {}) {
  const contents = result.contents;
  const rawSections = Array.isArray(contents)
    ? contents.map(section => shelf(section, availability))
    : contents?.contents
      ? [shelf(contents, availability)]
      : [];

  const sections = filter === 'song'
    ? rawSections.map(section => ({
        ...section,
        items: section.items.filter(value => value.kind === 'song' && value.itemType !== 'video'),
      }))
    : rawSections;

  const items = sections.flatMap(s => s.items);
  return {
    sections,
    items,
    tracks: items.filter(n => n.kind === 'song').map(withCleanTrackFields),
    artists: items.filter(n => n.kind === 'artist').map(withCleanArtistFields),
    albums: items.filter(n => n.kind === 'album').map(withCleanAlbumFields),
    hasMore: Boolean(result.has_continuation),
  };
}

export function withCleanTrackFields(track) {
  if (!track) return null;
  const { kind: _kind, ...dto } = track;
  return dto;
}

export function withCleanArtistFields(entry) {
  if (!entry) return null;
  const { kind: _kind, ...dto } = entry;
  return dto;
}

export function withCleanAlbumFields(entry) {
  if (!entry) return null;
  const { kind: _kind, ...dto } = entry;
  return dto;
}

export function albumResult(result, id, availability = DEFAULT_AVAILABILITY) {
  const header = result.header;
  const images = thumbnails(header?.thumbnails || header?.thumbnail || result.background);
  const cover = coverImage(images);
  const title = safeText(header?.title);
  const author = header?.author?.name || safeText(header?.strapline_text_one);
  const tracks = Array.from(result.contents || [])
    .map(node => item(node, { album: title, albumId: albumId(id), artist: author, coverUrl: cover }, availability))
    .filter(n => n?.kind === 'song')
    .map(withCleanTrackFields);

  return {
    id: albumId(id),
    source: YOUTUBE_SOURCE_ID,
    sourceId: id,
    title,
    artist: author || tracks[0]?.artist || '',
    ...(artist(header?.author?.channel_id) && { artistId: artistId(header.author.channel_id) }),
    subtitle: safeText(header?.subtitle),
    coverUrl: cover,
    description: safeText(header?.description?.description || header?.description),
    tracks,
    trackCount: tracks.length,
    sections: Array.from(result.sections || []).map(section => shelf(section, availability)),
  };
}

export function artistResult(result, id, songShelf, availability = DEFAULT_AVAILABILITY) {
  const header = result.header;
  const images = thumbnails(header?.thumbnails || header?.thumbnail);
  const sections = Array.from(result.sections || []).map(section => shelf(section, availability));
  const all = sections.flatMap(s => s.items);
  const tracks = (songShelf
    ? Array.from(songShelf.contents || []).map(node => item(node, {}, availability)).filter(n => n?.kind === 'song')
    : all.filter(n => n.kind === 'song')
  ).map(withCleanTrackFields);

  const photo = coverImage(images);
  return {
    id: artistId(id),
    source: YOUTUBE_SOURCE_ID,
    sourceId: id,
    name: safeText(header?.title),
    description: safeText(header?.description),
    coverUrl: photo,
    tracks,
    albums: all.filter(n => n.kind === 'album').map(withCleanAlbumFields),
    sections,
    total: tracks.length,
    hasMore: Boolean(songShelf?.continuation),
  };
}
