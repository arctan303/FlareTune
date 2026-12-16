import { buildTrackSearchFields, normalizeSearchText } from '../normalize.js';
import { SourceError } from '../registry.js';
import { parseArtistNames } from '../../utils/artistParser.js';

const invalid = message => new SourceError('INVALID_REQUEST', message, 400);
const text = value => {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > 1000) throw invalid('Invalid credit');
  return value.trim();
};

export async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function existingArtists(db, ids) {
  if (!Array.isArray(ids) || ids.length > 32 || new Set(ids).size !== ids.length
    || ids.some(id => typeof id !== 'string' || !/^art_[\w-]{1,252}$/u.test(id))) throw invalid('Invalid performer list');
  if (!ids.length) return [];
  // An explicit choice can link any registered identity. Free text and file
  // tags below still resolve against local names only.
  const { results } = await db.prepare('SELECT id, name FROM artists WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(ids)).all();
  if (results.length !== ids.length) throw invalid('Unknown artist');
  const artists = new Map(results.map(row => [row.id, row]));
  return ids.map(id => artists.get(id));
}

// The legacy text fields are also used by original-tag and lyric searches.
// Resolve exact DB identities first, then split multi-artist credits into ordered performers.
export async function resolveCatalogCredits(db, statements, payload, now, previous) {
  const artistText = payload.artist !== undefined ? payload.artist : payload.artistDisplay;
  const albumText = payload.album !== undefined ? payload.album : payload.albumDisplay;
  let artistDisplay = artistText === undefined ? previous?.artist_display ?? '' : text(artistText);
  let albumDisplay = albumText === undefined ? previous?.album_display ?? '' : text(albumText);
  const pending = new Map();

  async function findExactLocalArtist(norm) {
    if (!norm) return { status: 'missing', artist: null };
    const { results } = await db.prepare(`SELECT a.id, a.name FROM artists a
      WHERE a.source = 'local' AND a.name_norm = ? ORDER BY a.id LIMIT 2`).bind(norm).all();
    if (results.length === 1) return { status: 'found', artist: results[0] };
    if (results.length > 1) {
      const preferred = await db.prepare(`SELECT a.id, a.name FROM local_artist_defaults d JOIN artists a ON a.id = d.artist_id
        WHERE a.name_norm = d.name_norm AND d.name_norm = ? AND a.source = 'local'`).bind(norm).first();
      return preferred ? { status: 'found', artist: preferred } : { status: 'ambiguous', artist: null };
    }
    const aliasMatches = await db.prepare(`SELECT DISTINCT a.id, a.name FROM catalog_aliases ca
      JOIN artists a ON a.id = ca.entity_id
      WHERE ca.kind = 'artist' AND ca.normalized = ? AND a.source = 'local'
      ORDER BY a.id LIMIT 2`).bind(norm).all();
    if (aliasMatches.results?.length === 1) return { status: 'found', artist: aliasMatches.results[0] };
    return { status: 'missing', artist: null };
  }

  async function byName(name, cover = null) {
    if (!name) return null;
    const fields = buildTrackSearchFields({ title: name });
    const norm = fields.title_norm;
    if (!norm) return null;
    if (pending.has(norm)) return pending.get(norm);
    const exact = await findExactLocalArtist(norm);
    if (exact.status === 'found') return exact.artist;
    if (exact.status === 'ambiguous') return null;
    const id = 'art_loc_' + (await sha256Hex('local:artist:' + norm)).slice(0, 24);
    statements.push(db.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm,
      search_grams, cover_ref, metadata_json, created_at, updated_at)
      VALUES (?, 'local', ?, ?, ?, ?, ?, ?, '{}', ?, ?) ON CONFLICT(source, source_id) DO NOTHING`)
      .bind(id, norm, name, norm, fields.romanized_norm, fields.search_grams, cover, now, now));
    const person = { id, name };
    pending.set(norm, person);
    return person;
  }

  async function resolveArtistLine(rawText, cover = null) {
    if (!rawText) return [];
    const fullNorm = normalizeSearchText(rawText);
    if (!fullNorm) return [];
    if (pending.has(fullNorm)) return [pending.get(fullNorm)];
    const wholeMatch = await findExactLocalArtist(fullNorm);
    if (wholeMatch.status === 'found') return [wholeMatch.artist];
    if (wholeMatch.status === 'ambiguous') return [];

    const names = parseArtistNames(rawText).slice(0, 32);
    if (!names.length) return [];
    const resolved = [];
    const seenIds = new Set();
    for (const name of names) {
      const person = await byName(name, resolved.length === 0 ? cover : null);
      if (person && !seenIds.has(person.id)) {
        seenIds.add(person.id);
        resolved.push(person);
      }
    }
    return resolved;
  }

  let artistId = previous?.artist_id ?? null;
  const ids = payload.artistIds ?? (payload.artistId === undefined ? undefined : payload.artistId ? [payload.artistId] : []);
  if (payload.artistIds === null) throw invalid('Expected ordered artist IDs');
  let contributors, selectedArtists;
  let firstName = artistDisplay;
  if (ids !== undefined) {
    const people = await existingArtists(db, ids);
    selectedArtists = people;
    artistId = people[0]?.id ?? null;
    contributors = ids.slice(1);
    firstName = people[0]?.name ?? '';
    if (artistText === undefined) artistDisplay = people.map(a => a.name).join(' / ');
  } else if (!previous || artistDisplay !== previous.artist_display) {
    const people = await resolveArtistLine(artistDisplay, payload.artistCoverRef ?? null);
    artistId = people[0]?.id ?? null;
    contributors = people.slice(1).map(person => person.id);
    if (people[0]?.name) firstName = people[0].name;
  }

  let albumId = previous?.album_id ?? null;
  let albumMatch;
  if (payload.albumId !== undefined) {
    const id = payload.albumId;
    if (id !== null && (typeof id !== 'string' || !/^alb_[\w-]{1,252}$/u.test(id))) throw invalid('Invalid album');
    const selected = id && await db.prepare('SELECT title FROM albums WHERE id = ?').bind(id).first();
    if (id && !selected) throw invalid('Unknown album');
    albumId = id;
    if (albumText === undefined || !id) albumDisplay = selected?.title ?? '';
  } else if (!previous || albumDisplay !== previous.album_display || payload.albumArtistId !== undefined
    || payload.albumArtist !== undefined || payload.year !== undefined) {
    albumId = null;
    const year = payload.year ?? null;
    if (year !== null && (!Number.isInteger(year) || year < 1000 || year > 9999)) throw invalid('Invalid album year');
    const fields = buildTrackSearchFields({ title: albumDisplay });
    const norm = fields.title_norm;
    if (norm) {
      const owner = payload.albumArtistId !== undefined
        ? payload.albumArtistId === null ? null : (await existingArtists(db, [payload.albumArtistId]))[0]
        : payload.albumArtist !== undefined ? (await resolveArtistLine(text(payload.albumArtist)))[0] ?? null
          : artistId ? { id: artistId, name: firstName } : null;
      if (owner) {
        // The name and year describe this edition today. They can change
        // without freeing the source ID of an existing release. Resolve the
        // unique match inside the same write batch, after concurrent edits.
        const id = 'alb_loc_' + crypto.randomUUID().replaceAll('-', '');
        const candidates = `SELECT id FROM albums WHERE title_norm = ? AND source = 'local'
          AND artist_id = ? AND (? IS NULL OR year = ?) LIMIT 2`;
        const bindings = [norm, owner.id, year, year];
        statements.push(db.prepare(`INSERT INTO albums (id, source, source_id, title, title_norm, romanized_norm,
          search_grams, artist_display, artist_id, year, cover_ref, metadata_json, created_at, updated_at)
          SELECT ?, 'local', ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?
          WHERE NOT EXISTS (${candidates})`)
          .bind(id, 'release:' + id, albumDisplay, norm, fields.romanized_norm, fields.search_grams, owner.name,
            owner.id, year, payload.coverRef ?? payload.cover_ref ?? null, now, now, ...bindings));
        albumMatch = { sql: `(SELECT MIN(id) FROM (${candidates}) HAVING COUNT(*) = 1)`, bindings };
      }
    }
  }
  const album = albumMatch ?? { sql: '?', bindings: [albumId] };
  return { artistDisplay, albumDisplay, artistId, album, contributors, selectedArtists };
}

export function writeContributors(db, statements, id, contributors, replace = false) {
  if (!contributors) return;
  if (replace) statements.push(db.prepare('DELETE FROM track_contributors WHERE track_id = ?').bind(id));
  if (contributors.length) statements.push(db.prepare(`INSERT INTO track_contributors(track_id, position, artist_id)
    SELECT ?, key + 1, value FROM json_each(?)`).bind(id, JSON.stringify(contributors)));
}
