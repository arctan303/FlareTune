import { formatCoverUrl, formatUnifiedAlbum, formatUnifiedArtist } from '../sources/registry.js';
import { chineseScriptSql } from './lyrics/policy.js';
import { convertChinese, hasChineseHint } from '../services/chineseScript.js';
import { readSourceRows } from '../sources/catalogRows.js';
import { artistGroupRowsStatement, buildArtistGroupState, groupProfile } from './artistGroups.js';

const unique = values => [...new Set(values.filter(Boolean))];
const byIds = (db, projection, ids) => ids.length && db.prepare(
  `${projection} WHERE id IN (SELECT value FROM json_each(?))`,
).bind(JSON.stringify(ids));

// Track lists only need names. Fetch artwork and artist metadata for visible
// cards, never for every track in a long history or playlist.
const artistNames = `SELECT id, source, COALESCE(NULLIF(json_extract(metadata_json, '$.displayName'), ''), name) AS name FROM artists`;
const albumTitles = `SELECT id, source, COALESCE(NULLIF(json_extract(metadata_json, '$.displayName'), ''), title) AS title FROM albums`;
const artistCards = 'SELECT id, source, name, cover_ref, metadata_json FROM artists';
const albumCards = 'SELECT id, source, title, artist_id, artist_display, year, cover_ref, metadata_json FROM albums';

// Resolve one response at a time. Raw credits remain available for the
// workbench and identity edits. Never use a display string as a foreign key.
export async function projectCatalog(db, data, { links: knownLinks, groups: knownGroups, cards, admin = false, pins = false, archivedTracks, chineseScript } = {}) {
  if (!data) return data;
  const singleTrack = data.id?.startsWith('trk_');
  const tracks = singleTrack ? [data] : data.tracks ?? [];
  const albums = data.id?.startsWith('alb_') ? [data] : data.albums ?? [];
  const artists = singleTrack ? [] : data.id?.startsWith('art_') ? [data] : data.artists ?? [];
  if (!tracks.length && !albums.length && !artists.length) return data;
  const entries = (data.sections ?? []).flatMap(section => section.items ?? []);
  const recordings = [...tracks, ...entries.filter(item => item.id?.startsWith('trk_'))];
  const trackIds = unique(recordings.map(track => track.id));
  const remoteIds = unique(recordings.filter(t => t.source && t.source !== 'local').map(t => t.id));
  const albumEntries = entries.filter(a => a.id?.startsWith('alb_'));
  const artistEntries = entries.filter(a => a.id?.startsWith('art_'));
  const showAlbums = albums.length || albumEntries.length;
  const showArtists = artists.length || artistEntries.length;
  const pageIds = unique([...recordings.map(t => t.albumId), ...albums.map(a => a.id), ...albumEntries.map(a => a.id)])
    .filter(id => !cards?.albums.has(id));
  const needsGroups = knownLinks === undefined || (!knownGroups && Object.keys(knownLinks ?? {}).length > 0);
  // Search already has the visible cards. Resolve any other visible release
  // IDs with the credits. Only the stored YouTube rows can reveal more IDs.
  const { script, groups: groupRows = [], credits = [], storedTracks = archivedTracks ?? [], pageAlbums = [] } = await readSourceRows(db, {
    script: !admin && chineseScript === undefined && db.prepare(`SELECT ${chineseScriptSql} AS mode`),
    pageAlbums: cards && byIds(db, showAlbums ? albumCards : albumTitles, pageIds),
    groups: needsGroups && artistGroupRowsStatement(db),
    credits: trackIds.length && db.prepare(`SELECT track_id, artist_id FROM track_contributors
      WHERE track_id IN (SELECT value FROM json_each(?)) ORDER BY track_id, position`)
      .bind(JSON.stringify(trackIds)),
    // Probe the requested primary keys first. Filtering by source before the
    // ID list otherwise scans every YouTube row, even for a single detail.
    storedTracks: !archivedTracks && remoteIds.length && db.prepare(`SELECT t.id, cataloged_at, artist_id, COALESCE(album_id,
      json_extract(metadata_json, '$.providerAlbumId'), json_extract(metadata_json, '$.youtubeAlbumId')) AS album_id, language,
      json_extract(metadata_json, '$.languageSource') AS language_source,
      CASE WHEN json_type(metadata_json, '$.catalogOriginal.title') IS NOT NULL THEN title END AS custom_title,
      CASE WHEN json_type(metadata_json, '$.catalogOriginal.artist') IS NOT NULL THEN artist_display END AS custom_artist,
      CASE WHEN json_type(metadata_json, '$.catalogOriginal.album') IS NOT NULL THEN album_display END AS custom_album,
      CASE WHEN json_type(metadata_json, '$.catalogOriginal.cover') IS NOT NULL THEN cover_ref END AS custom_cover,
      COALESCE(json_extract(metadata_json, '$.providerArtistLine'), json_extract(metadata_json, '$.youtubeArtistLine')) AS original_credits
      FROM json_each(?) requested CROSS JOIN tracks t ON t.id = requested.value
      WHERE t.source <> 'local' AND t.source_verified_at IS NOT NULL`).bind(JSON.stringify(remoteIds)),
  });
  const groupState = needsGroups ? buildArtistGroupState(groupRows) : null;
  const links = knownLinks ?? groupState.links;
  const groupMap = knownGroups ?? groupState?.groups ?? {};
  const linkedOwners = new Set(Object.values(links));
  const canonical = id => links[id] ?? id;
  const existing = new Map(storedTracks.map(t => [t.id, t]));
  const byTrack = new Map();
  for (const { track_id, artist_id } of credits) {
    if (!byTrack.has(track_id)) byTrack.set(track_id, []);
    byTrack.get(track_id).push(artist_id);
  }
  const remaining = unique(storedTracks.map(t => t.album_id));
  const albumIds = cards ? remaining.filter(id => !cards.albums.has(id) && !pageIds.includes(id))
    : unique([...pageIds, ...remaining]);
  const releases = showAlbums && albumIds.length
    ? (await byIds(db, albumCards, albumIds).all()).results : [];
  const artistIds = unique([
    ...artists.map(a => a.id), ...albums.map(a => a.artistId), ...releases.map(a => a.artist_id),
    ...pageAlbums.map(a => a.artist_id),
    ...artistEntries.map(a => a.id), ...storedTracks.map(t => t.artist_id),
    ...credits.map(c => c.artist_id), ...recordings.map(t => t.artistId),
    ...recordings.flatMap(t => t.artists?.map(a => a.id) ?? []),
  ]);
  const { profiles = [], titles = [] } = await readSourceRows(db, {
    profiles: byIds(db, showArtists ? artistCards : artistNames,
      unique([...artistIds, ...artistIds.map(canonical)]).filter(id => !cards?.artists.has(id))),
    titles: !showAlbums && byIds(db, albumTitles, albumIds),
  });
  const people = new Map(cards?.artists);
  for (const row of profiles) people.set(row.id, showArtists ? formatUnifiedArtist(row) : row);
  for (const id of unique([...artistIds, ...artistIds.map(canonical)])) {
    const group = groupMap[id];
    if (group) people.set(id, groupProfile(group));
  }
  const albumMap = new Map(cards?.albums);
  for (const row of [...pageAlbums, ...releases, ...titles]) albumMap.set(row.id, showAlbums ? formatUnifiedAlbum(row) : row);
  function person(a) {
    const id = canonical(a.id);
    const saved = people.get(id);
    if (!saved) return a;
    const source = a.source ?? saved.source;
    const { photo: _oldPhoto, ...base } = a;
    return { ...base, name: saved.name, canonicalArtistId: id, canonicalSource: saved.source ?? null,
      ...(saved.photo && { photo: saved.photo }),
      ...(linkedOwners.has(id) ? { merged: true } : {}),
      ...(pins ? { source, coverUrl: saved.coverUrl ?? (saved.source === 'local' ? null : a.coverUrl) }
        : saved.coverUrl && { coverUrl: saved.coverUrl }) };
  }
  function release(a) {
    const saved = albumMap.get(a.id);
    const edits = saved?.metadata?.catalogEdits;
    const artistId = edits?.artist ? saved.artistId : saved?.artistId ?? a.artistId;
    const who = people.get(canonical(artistId));
    return { ...a, ...(saved && { title: saved.title,
      ...(pins && { coverUrl: saved.coverUrl ?? a.coverUrl, artist: saved.artist }) }),
      ...(edits?.year && { year: saved.year }),
      ...(edits?.artist && { artistId, artist: saved.artist, artistSource: null,
        ...(a.artists && { artists: who ? [{ id: who.id, name: who.name, source: who.source }] : [] }) }),
      ...(who && { artistId: who.id, artist: who.name, artistSource: who.source }) };
  }
  function recording(t) {
    const more = byTrack.get(t.id);
    const row = existing.get(t.id);
    // A live provider result can still contain the old title, cover or full
    // credit line. An explicit empty assignment is different from no edit.
    if (t.source && t.source !== 'local') t = { ...t, cataloged: row?.cataloged_at != null,
      ...(row?.custom_title != null && { title: row.custom_title, ...(t.displayTitle && { displayTitle: row.custom_title }) }),
      ...(row?.custom_artist != null && { artist: row.custom_artist, artistId: row.artist_id, artists: [] }),
      ...(row?.custom_album != null && { album: row.custom_album, albumId: row.album_id }),
      ...(row?.custom_cover != null && { coverUrl: formatCoverUrl(row.custom_cover) }),
    };
    const artistId = row?.artist_id || t.artistId;
    const albumId = row?.album_id || t.albumId;
    const direct = row?.original_credits && (row.artist_id || row.cataloged_at) ? JSON.parse(row.original_credits)
      : !row?.artist_id && !more && t.artists?.length ? t.artists : null;
    // Most recordings have a single credit. Avoid per-row sets and arrays
    // for this path, retaining the original assignment for administrators.
    if (!direct && !more && artistId && !admin) {
      const performer = people.get(canonical(artistId)) ?? people.get(artistId);
      if (performer) {
        const artist = { id: performer.id, name: performer.name, source: performer.source };
        return { ...t, artist: artist.name, artistId: artist.id, artists: [artist],
          ...(albumId && { albumId, album: albumMap.get(albumId)?.title ?? t.album }),
          ...(row && (row.language || row.language_source === 'manual') && { language: row.language }) };
      }
    }
    const refs = direct ?? unique([artistId, ...(more ?? [])]).map(id => ({ id }));
    const original = refs.map(a => {
      const saved = people.get(a.id);
      return saved ? { id: saved.id, name: saved.name, source: saved.source } : a.name ? a : null;
    }).filter(Boolean);
    const seen = new Set();
    const performers = original.flatMap(a => {
      const id = canonical(a.id);
      const saved = people.get(id);
      if (!id) return [a];
      if (seen.has(id)) return [];
      seen.add(id);
      return [saved ? { id, name: saved.name, source: saved.source } : a];
    });
    const album = albumMap.get(albumId);
    const primary = performers.find(a => a.id);
    return { ...t,
      ...(albumId && { albumId }),
      ...(row && (row.language || row.language_source === 'manual') && { language: row.language }),
      ...(admin && { originalArtist: t.artist, originalAlbum: t.album, creditedArtists: original,
        albumSource: album?.source ?? null, customCover: row?.custom_cover != null }),
      ...(performers.length && { artists: performers, artistId: primary?.id ?? t.artistId,
        artist: performers.map(a => a.name).join(' / ') }),
      ...(album && { album: album.title }),
    };
  }
  // This is the last read projection. Neither source metadata nor admin
  // edit forms should ever receive a converted value for persistence.
  const mode = admin ? 'original' : chineseScript ?? script?.[0]?.mode;
  const display = value => {
    if (mode !== 'simplified' && mode !== 'traditional') return value;
    const result = { ...value };
    // A Chinese credit can disambiguate an unlabelled release such as 葉惠美.
    // A language tag takes precedence and names are assessed separately.
    const creditLanguage = ['ja', 'ko'].includes(value.language) ? value.language : '';
    const language = value.language || (hasChineseHint(value.artist) ? 'zh' : '');
    for (const key of ['title', 'displayTitle', 'name', 'artist', 'album']) {
      if (typeof result[key] !== 'string') continue;
      result[key] = convertChinese(result[key], mode, key === 'artist' || key === 'name' ? creditLanguage : language);
    }
    if (value.artists) result.artists = value.artists.map(artist => ({
      ...artist, name: convertChinese(artist.name, mode, creditLanguage),
    }));
    return result;
  };
  // The same recording can also appear on a shelf without the smart title.
  // Reuse matching evidence by ID without making more provider requests.
  const titlesById = entries.length && new Map(tracks.filter(t => t.id && t.displayTitle).map(t => [t.id, t.displayTitle]));
  const trackView = t => {
    const title = titlesById && titlesById.get(t.id);
    return display(recording(title && !t.displayTitle ? { ...t, title, displayTitle: title } : t));
  };
  const artistView = a => display(person(a));
  const albumView = a => display(release(a));
  if (singleTrack) return trackView(data);
  // The provider still lists recordings that FT has reassigned or cleared.
  // Only suppress them on the old identity page. Search and private lists
  // retain the recording and receive its current credits.
  function belongs(value) {
    if (data.id?.startsWith('art_') && value.id?.startsWith('alb_')) {
      const saved = albumMap.get(value.id);
      if (saved?.metadata?.catalogEdits?.artist) return canonical(saved.artistId) === canonical(data.id);
    }
    const row = existing.get(value.id);
    if (data.id?.startsWith('art_') && row?.custom_artist != null) {
      return [row.artist_id, ...(byTrack.get(value.id) ?? [])].some(id => canonical(id) === canonical(data.id));
    }
    if (data.id?.startsWith('alb_') && row?.custom_album != null) return row.album_id === data.id;
    return true;
  }
  const visible = data.id ? tracks.filter(belongs) : tracks;
  const result = data.id?.startsWith('art_') ? artistView(data) : data.id?.startsWith('alb_') ? albumView(data) : { ...data };
  const item = value => value.id?.startsWith('art_') ? artistView(value)
    : value.id?.startsWith('alb_') ? albumView(value) : value.id?.startsWith('trk_') ? trackView(value) : value;
  return { ...result, ...(entries.length && { sections: data.sections.map(section => ({
    ...section, ...(section.items && { items: section.items.filter(belongs).map(item) }),
  })) }), ...(data.tracks && { tracks: visible.map(trackView) }),
    ...(visible.length !== tracks.length && Number.isInteger(data.total)
      && { total: Math.max(visible.length, data.total - tracks.length + visible.length) }),
    ...(data.artists && !albumMap.get(data.id)?.metadata?.catalogEdits?.artist && { artists: artists.map(artistView) }),
    ...(data.albums && { albums: albums.filter(belongs).map(albumView) }) };
}
