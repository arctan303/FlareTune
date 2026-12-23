import { buildTrackSearchFields } from '../sources/normalize.js';
import { resolveCatalogCredits, writeContributors } from '../sources/local/credits.js';
import { isValidSongLanguage } from '../utils/songLanguage.js';
import { InstanceRequestError, liveAdmin } from './freshAuth.js';

export const archived = `t.source <> 'local' AND t.id = 'trk_' || t.source || '_' || t.source_id
  AND t.cataloged_at IS NOT NULL AND t.source_verified_at IS NOT NULL AND t.availability <> 'deleted'`;

const conflict = () => new InstanceRequestError('REVISION_CONFLICT', 409, 'Recording changed');
const invalid = () => new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid catalog change');
const fields = new Set(['expectedUpdatedAt', 'title', 'artistIds', 'artistCredits', 'artist', 'albumId', 'album', 'language', 'coverRef']);
const validName = value => typeof value === 'string' && value.length <= 1024 && !/[\u0000-\u001f\u007f]/u.test(value);
const coverName = /^cover\/[a-f0-9]{16}\.(?:jpg|jpeg|png|webp)$/u;

function validate(input, remove) {
  if (typeof input?.expectedUpdatedAt !== 'string' || Object.keys(input).length < 2) throw invalid();
  if (remove) {
    if (input.confirmDelete !== true || Object.keys(input).length !== 2) throw invalid();
    return;
  }
  if (Object.keys(input).some(key => !fields.has(key))
    || input.title !== undefined && (!validName(input.title) || !input.title.trim())
    || input.artist !== undefined && (!validName(input.artist) || input.artistIds !== undefined)
    || input.album !== undefined && (!validName(input.album) || input.albumId !== undefined)
    || input.coverRef != null && (typeof input.coverRef !== 'string' || !coverName.test(input.coverRef))
    || input.language != null && !isValidSongLanguage(input.language)) throw invalid();
}

// Some source credits have a name but no artist ID. Accept references to
// those slots on this exact recording revision, never client-provided text.
function creditLine(input, current) {
  const entries = input.artistCredits;
  if (entries === undefined) return null;
  if (input.artist !== undefined || input.artistIds !== undefined || !Array.isArray(entries)
    || !entries.length || entries.length > 32 || !Array.isArray(current)) throw invalid();
  const kept = new Set();
  return entries.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 1) throw invalid();
    if (typeof entry.id === 'string') return { id: entry.id };
    const index = entry.keepIndex;
    if (!Number.isInteger(index) || index < 0 || index >= current.length || kept.has(index)
      || current[index]?.id !== null || !current[index].name) throw invalid();
    kept.add(index);
    return current[index];
  });
}

// Keep the original value only for fields explicitly changed on this instance.
// An edit never changes the upstream recording, media capabilities or source ID.
async function edit(db, statements, row, meta, input, now) {
  const original = meta.catalogOriginal ??= {};
  const currentArtistLine = meta.providerArtistLine ?? meta.youtubeArtistLine;
  const currentAlbumId = meta.providerAlbumId ?? meta.youtubeAlbumId;
  const line = creditLine(input, currentArtistLine);
  const payload = line ? { ...input, artistIds: line.filter(person => person.id != null).map(person => person.id) } : input;
  const credits = await resolveCatalogCredits(db, statements, payload, now, row);
  if (input.title !== undefined) {
    original.title ??= row.title;
    row.title = input.title.trim();
  }
  if (credits.contributors) {
    if (!original.artist) {
      const { results } = await db.prepare('SELECT artist_id FROM track_contributors WHERE track_id = ? ORDER BY position')
        .bind(row.id).all();
      original.artist = { id: row.artist_id, name: row.artist_display, line: currentArtistLine,
        contributors: results.map(item => item.artist_id) };
    }
    if (line?.some(person => person.id === null)) {
      const names = new Map(credits.selectedArtists.map(person => [person.id, person.name]));
      credits.artistDisplay = line.map(person => person.id ? names.get(person.id) : person.name).join(' / ');
      meta.providerArtistLine = line;
      delete meta.youtubeArtistLine;
    } else {
      delete meta.providerArtistLine;
      delete meta.youtubeArtistLine;
    }
  }
  if (input.albumId !== undefined || input.album !== undefined && input.album.trim() !== row.album_display) {
    original.album ??= { id: row.album_id, title: row.album_display, providerId: currentAlbumId };
    // The admission trigger must not reattach a release the administrator cleared.
    delete meta.providerAlbumId;
    delete meta.youtubeAlbumId;
  }
  if (input.language !== undefined) {
    original.language ??= { value: row.language, source: meta.languageSource };
    row.language = input.language;
    meta.languageSource = 'manual';
  }
  if (input.coverRef) {
    original.cover ??= { ref: row.cover_ref };
    row.cover_ref = input.coverRef;
  } else if (input.coverRef === null && original.cover) {
    row.cover_ref = original.cover.ref;
    delete original.cover;
  }
  if (!Object.keys(original).length) delete meta.catalogOriginal;
  return credits;
}

// A verified source snapshot may still back playlists, lyrics and history.
// Leave those references intact, just as for a recording awaiting admission.
function withdraw(row, meta) {
  const original = meta.catalogOriginal ?? {};
  delete meta.catalogOriginal;
  row.cataloged_at = null;
  if (original.title !== undefined) row.title = original.title;
  if (original.cover) row.cover_ref = original.cover.ref;
  if (original.language) {
    row.language = original.language.value;
    meta.languageSource = original.language.source;
  }
  // Early installations stored a manual language without a source value.
  // A fresh admission may fill that gap again from verified evidence.
  if (meta.languageSource === 'manual') {
    row.language = null;
    delete meta.languageSource;
  }
  if (original.artist) {
    if (original.artist.line !== undefined) meta.providerArtistLine = original.artist.line;
    else delete meta.providerArtistLine;
    delete meta.youtubeArtistLine;
  }
  if (original.album) {
    if (original.album.providerId !== undefined) meta.providerAlbumId = original.album.providerId;
    else delete meta.providerAlbumId;
    delete meta.youtubeAlbumId;
  }
  return {
    artistId: original.artist ? original.artist.id : row.artist_id,
    artistDisplay: original.artist?.name ?? row.artist_display,
    contributors: original.artist?.contributors,
    album: { sql: '?', bindings: [original.album ? original.album.id : row.album_id] },
    albumDisplay: original.album?.title ?? row.album_display,
  };
}

export async function changeArchived(context, row, input, remove) {
  validate(input, remove);
  if (input.expectedUpdatedAt !== row.updated_at) throw conflict();
  const { db, session, accountId } = context;
  const now = new Date(Math.max(Date.now(), (Date.parse(row.updated_at) || 0) + 1)).toISOString();
  const meta = JSON.parse(row.metadata_json);
  const statements = [];
  const oldTitle = row.title;
  const { artistId, artistDisplay, contributors, album, albumDisplay } = remove
    ? withdraw(row, meta) : await edit(db, statements, row, meta, input, now);
  // The FTS trigger rewrites its index whenever these columns appear in SET.
  const index = row.title !== oldTitle || row.artist_display !== artistDisplay || row.album_display !== albumDisplay
    ? buildTrackSearchFields({ title: row.title, artist: artistDisplay, album: albumDisplay }) : null;
  const auth = [session.tokenHash, accountId, new Date().toISOString()];
  // An expired session or stale revision must roll back even credit creation.
  // The audit action is NOT NULL, as in the local track editing transaction.
  statements.unshift(db.prepare(`INSERT INTO audit_events(actor_account_id, action, target_type, target_id, created_at)
    VALUES (?, CASE WHEN ${liveAdmin} AND EXISTS (
      SELECT 1 FROM tracks t WHERE t.id = ? AND t.updated_at = ? AND ${archived}
    ) THEN ? END, 'track', ?, ?)`)
    .bind(accountId, ...auth, row.id, row.updated_at,
      remove ? 'catalog.track.withdraw' : 'catalog.track.update', row.id, now));
  writeContributors(db, statements, row.id, contributors, true);
  statements.push(db.prepare(`UPDATE tracks SET title = ?, artist_display = ?, album_display = ?,
      artist_id = ?, album_id = ${album.sql}, language = ?, cover_ref = ?, cataloged_at = ?, metadata_json = ?,
      ${index ? 'title_norm = ?, artist_norm = ?, album_norm = ?, romanized_norm = ?, search_grams = ?,' : ''}
      updated_at = ?
    WHERE id = ? AND updated_at = ? RETURNING *`)
    .bind(row.title, artistDisplay, albumDisplay, artistId, ...album.bindings, row.language, row.cover_ref,
      row.cataloged_at, JSON.stringify(meta), ...(index ? [index.title_norm, index.artist_norm, index.album_norm,
        index.romanized_norm, index.search_grams] : []), now, row.id, row.updated_at));
  try {
    const result = await db.batch(statements);
    const saved = result.at(-1).results[0];
    if (!saved) throw conflict();
    return saved;
  } catch (error) {
    if (/NOT NULL constraint failed: audit_events\.action/iu.test(error?.message ?? '')) {
      if (!(await db.prepare(`SELECT ${liveAdmin} AS active`).bind(...auth).first())?.active) {
        throw new InstanceRequestError('FORBIDDEN', 403, 'Administrator required');
      }
      throw conflict();
    }
    throw error;
  }
}
