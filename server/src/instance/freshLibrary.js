import { joinedTrackColumns } from '../sources/catalogRows.js';
import { formatCoverUrl, formatUnifiedTrack } from '../sources/registry.js';
import { admissionStatements, assertRegistrationSourceCurrent, completeAdmissionArtwork, prepareTrackAdmission, trackReferenceScope } from './externalTrackRegistration.js';
import { freshAccountImageUrl, playlistCoverSlotPrefix } from './freshAccountAvatar.js';
import { InstanceRequestError, liveNormalSession } from './freshAuth.js';
import { resolveUnavailableStates } from './sourceContext.js';

const maxPlaylistTracks = 500;
const invalid = message => new InstanceRequestError('INVALID_REQUEST', 400, message);
const notFound = () => new InstanceRequestError('PLAYLIST_NOT_FOUND', 404, 'Playlist not found');
const conflict = () => new InstanceRequestError('REVISION_CONFLICT', 409, 'Playlist changed');

const coverFields = `json_extract(cover.value_json, '$') AS cover_image_id, cover.revision AS cover_revision`;
const joinCover = `LEFT JOIN instance_settings cover ON cover.key = '${playlistCoverSlotPrefix}' || l.id
  AND cover.updated_by = l.account_id AND l.kind = 'regular'`;

function trackIds(value, { min = 0, max = maxPlaylistTracks } = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max || new Set(value).size !== value.length
    || value.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/u.test(id))) {
    throw invalid('Invalid track IDs');
  }
  return value;
}

function metadata({ name, description }, { required = false } = {}) {
  function field(value, maximum, minimum) {
    if (value === undefined && !minimum) return undefined;
    if (typeof value !== 'string') throw invalid('Invalid playlist metadata');
    const text = value.trim();
    if ([...text].length < minimum || [...text].length > maximum) throw invalid('Invalid playlist metadata');
    return text;
  }
  return { name: name === undefined && !required ? undefined : field(name, 40, 1), description: field(description, 300, 0) };
}

function requireRevision(revision) {
  if (!Number.isSafeInteger(revision) || revision < 1) throw invalid('Invalid playlist revision');
}

function writeAuthority(session, protocolScope) {
  if (!protocolScope) return { predicate: liveNormalSession, bindings: time => [session.tokenHash, session.account.accountId, time] };
  // Scope is provided only by an authenticated protocol handler, separate from
  // the public request body. It must own the same account as the playlist.
  if (protocolScope.accountId !== session.account.accountId) {
    throw new InstanceRequestError('UNAUTHORIZED', 401, 'Invalid playlist authorization');
  }
  return protocolScope;
}

export function playlistSummary(row, previewCoverUrl = formatCoverUrl(row.preview_cover_ref)) {
  const coverUrl = row.cover_revision == null ? row.cover_ref : freshAccountImageUrl(row.cover_image_id);
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    description: row.description,
    songCount: row.cached_item_count,
    revision: row.revision,
    createdAt: Date.parse(row.created_at),
    updatedAt: Date.parse(row.updated_at),
    coverUrl,
    customCoverUrl: row.kind === 'regular' && coverUrl?.startsWith('/api/account/images/') ? coverUrl : null,
    coverRevision: row.cover_revision ?? 0,
    previewCovers: row.kind === 'regular' && previewCoverUrl ? [previewCoverUrl] : [],
  };
}

export function accountPlaylistIndexStatement(db, accountId) {
  return db.prepare(`SELECT l.*, ${coverFields}, (
      SELECT t.cover_ref FROM member_playlist_items p JOIN tracks t ON t.id = p.track_id
      WHERE p.playlist_id = l.id AND l.kind = 'regular' AND t.availability <> 'deleted'
        AND TRIM(t.cover_ref) NOT IN ('', '/placeholder-album.svg')
      ORDER BY p.sort_order, p.track_id LIMIT 1
    ) AS preview_cover_ref FROM member_playlists l ${joinCover} WHERE l.account_id = ?
    ORDER BY l.kind = 'favorite' DESC, l.created_at, l.id`).bind(accountId);
}

export async function readAccountPlaylists(db, accountId) {
  const { results } = await accountPlaylistIndexStatement(db, accountId).all();
  return { playlists: results.map(row => playlistSummary(row)) };
}

function playlistDetailStatements(db, accountId, id) {
  return [
    db.prepare(`SELECT l.*, ${coverFields} FROM member_playlists l ${joinCover}
      WHERE l.account_id = ? AND l.id = ?`).bind(accountId, id),
    db.prepare(`SELECT ${joinedTrackColumns}, p.added_at, p.sort_order, e.enabled AS extension_enabled, e.status AS extension_status
      FROM member_playlists l JOIN member_playlist_items p ON p.playlist_id = l.id
      JOIN tracks t ON t.id = p.track_id LEFT JOIN extensions e ON e.id = t.source AND e.kind = 'source'
      WHERE l.account_id = ? AND l.id = ?
      ORDER BY p.sort_order ASC, p.track_id ASC`).bind(accountId, id),
  ];
}

async function playlistDetail([playlist, members], sourceContext) {
  const row = playlist.results[0];
  if (!row) throw notFound();
  const externalSources = sourceContext
    ? [...new Set(members.results.filter(track => track.source !== 'local').map(track => track.source))]
    : [];
  const unavailableMap = externalSources.length ? await resolveUnavailableStates(sourceContext, externalSources) : new Map();
  const tracks = members.results.map(track => ({
    ...formatUnifiedTrack(track, track.source === 'local' ? undefined : unavailableMap.get(track.source) || {
      enabled: track.extension_enabled === 1, status: track.extension_status,
    }),
    addedAt: Date.parse(track.added_at), sortOrder: track.sort_order,
  }));
  const firstCover = members.results.find(track => {
    const cover = track.cover_ref?.trim();
    return cover && cover !== '/placeholder-album.svg' && track.availability !== 'deleted';
  });
  const previewCoverUrl = formatCoverUrl(firstCover?.cover_ref);
  return { playlist: { ...playlistSummary(row, previewCoverUrl), tracks } };
}

export async function readAccountPlaylist(db, accountId, id, sourceContext) {
  return playlistDetail(await db.batch(playlistDetailStatements(db, accountId, id)), sourceContext);
}

async function confirmedTracks(db, encodedIds) {
  const references = trackReferenceScope(encodedIds);
  return (await db.prepare(`SELECT ${references.predicate} AS valid`).bind(...references.bindings).first()).valid === 1;
}

async function finishAdmission(sourceContext, plan) {
  if (!sourceContext || !plan?.artworkJobs?.length) return;
  const work = completeAdmissionArtwork(sourceContext, plan);
  if (sourceContext.executionContext?.waitUntil) sourceContext.executionContext.waitUntil(work.catch(() => {}));
  else await work;
}

async function assertWriteAuthority(db, authority) {
  const result = await db.prepare(`SELECT ${authority.predicate} AS active`)
    .bind(...authority.bindings(new Date().toISOString())).first();
  if (result?.active !== 1) throw new InstanceRequestError('UNAUTHORIZED', 401, 'Session is no longer active');
}

export async function createAccountPlaylist(db, session, body, { protocolScope, sourceContext } = {}) {
  const accountId = session.account.accountId;
  const authority = writeAuthority(session, protocolScope);
  const { name, description = '' } = metadata(body, { required: true });
  const ids = trackIds(body.trackIds ?? []);
  const encoded = JSON.stringify(ids);
  const key = body.idempotencyKey;
  if (key !== undefined && (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(key))) {
    throw invalid('Invalid playlist request ID');
  }
  const fingerprint = key ? JSON.stringify([name, description, encoded]) : null;
  async function replay() {
    if (!key) return null;
    const receipt = await db.prepare(`SELECT playlist_id, fingerprint FROM member_playlist_create_receipts
      WHERE account_id = ? AND request_id = ?`).bind(accountId, key).first();
    if (!receipt) return null;
    if (receipt.fingerprint !== fingerprint) throw conflict();
    return { ...await readAccountPlaylist(db, accountId, receipt.playlist_id, sourceContext), outcome: 'noop' };
  }
  const previous = await replay();
  if (previous) return previous;
  const plan = await prepareTrackAdmission(sourceContext ?? {}, ids, { requireAll: true });
  const references = trackReferenceScope(encoded, plan);
  const id = `pl_${crypto.randomUUID().replaceAll('-', '')}`;
  const time = new Date().toISOString();
  const statements = [
    db.prepare(`INSERT INTO member_playlists (id, account_id, name, description, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ? WHERE ${authority.predicate} AND ${references.predicate}
      AND (SELECT COUNT(*) FROM member_playlists WHERE account_id = ? AND kind = 'regular') < 50
      AND NOT EXISTS (SELECT 1 FROM member_playlist_create_receipts WHERE account_id = ? AND request_id = ?)
      RETURNING id`)
      .bind(id, accountId, name, description, time, time, ...authority.bindings(time), ...references.bindings, accountId, accountId, key ?? null),
    ...admissionStatements(db, plan, time, {
      predicate: 'EXISTS (SELECT 1 FROM member_playlists WHERE id = ? AND account_id = ?)', bindings: [id, accountId],
    }),
    db.prepare(`INSERT INTO member_playlist_items (playlist_id, track_id, sort_order, added_at)
      SELECT ?, value, CAST(key AS INTEGER), ? FROM json_each(?)
      WHERE EXISTS (SELECT 1 FROM member_playlists WHERE id = ? AND account_id = ?)`)
      .bind(id, time, encoded, id, accountId),
  ];
  if (key) statements.push(db.prepare(`INSERT INTO member_playlist_create_receipts
    (account_id, request_id, playlist_id, fingerprint) SELECT ?, ?, ?, ?
    WHERE EXISTS (SELECT 1 FROM member_playlists WHERE id = ? AND account_id = ?)`)
    .bind(accountId, key, id, fingerprint, id, accountId));
  const results = await db.batch([...statements, ...playlistDetailStatements(db, accountId, id)]);
  // D1 reports trigger side effects in meta.changes, so use the inserted playlist row.
  if (results[0].results[0]) {
    await finishAdmission(sourceContext, plan);
    return { ...await playlistDetail(results.slice(statements.length), sourceContext), outcome: 'applied' };
  }
  await assertWriteAuthority(db, authority);
  const concurrent = await replay();
  if (concurrent) return concurrent;
  if (!await confirmedTracks(db, encoded)) {
    await assertRegistrationSourceCurrent(db, plan);
    throw new InstanceRequestError('TRACK_NOT_FOUND', 404, 'Track not found');
  }
  const count = await db.prepare("SELECT COUNT(*) AS total FROM member_playlists WHERE account_id = ? AND kind = 'regular'")
    .bind(accountId).first();
  if (count.total >= 50) throw new InstanceRequestError('PLAYLIST_LIMIT_REACHED', 409, 'Playlist limit reached');
  throw conflict();
}

export async function updateAccountPlaylist(db, session, id, mode, body, { protocolScope, sourceContext } = {}) {
  const accountId = session.account.accountId;
  const authority = writeAuthority(session, protocolScope);
  const { expectedRevision } = body;
  requireRevision(expectedRevision);
  const { playlist } = await readAccountPlaylist(db, accountId, id, sourceContext);
  if (playlist.revision !== expectedRevision) throw conflict();
  const updatesMetadata = mode === 'metadata' || mode === 'replace';
  const edits = updatesMetadata ? metadata(body) : {};
  if ((mode === 'delete' || edits.name !== undefined || edits.description !== undefined) && playlist.kind !== 'regular') {
    throw new InstanceRequestError('FORBIDDEN', 403, 'The favorite playlist is managed by the instance');
  }
  if (mode === 'metadata' && edits.name === undefined && edits.description === undefined) throw invalid('No playlist metadata provided');
  const current = playlist.tracks.map(track => track.id);
  const next = new Set(current);
  const addedTrackIds = [];
  const noopTrackIds = [];
  if (mode === 'add') {
    for (const track of trackIds(body.trackIds, { min: 1, max: 100 })) {
      if (next.has(track)) noopTrackIds.push(track);
      else addedTrackIds.push(track);
      next.add(track);
    }
  } else if (mode === 'remove') {
    for (const track of trackIds(body.trackIds, { min: 1 })) next.delete(track);
  } else if (mode === 'replace') {
    next.clear();
    for (const track of trackIds(body.trackIds)) next.add(track);
  }
  if (next.size > maxPlaylistTracks) throw new InstanceRequestError('PLAYLIST_SONG_LIMIT_REACHED', 409, 'Track limit reached');
  const ordered = [...next];
  const changedOrder = ordered.length !== current.length || ordered.some((track, i) => track !== current[i]);
  const name = edits.name ?? playlist.name;
  const description = edits.description ?? playlist.description;
  const scope = 'id = ? AND account_id = ? AND revision = ?';
  const owner = [id, accountId, expectedRevision];
  if (mode === 'delete') {
    const [deleted] = await db.batch([
      db.prepare(`DELETE FROM member_playlists
        WHERE ${scope} AND kind = 'regular' AND ${authority.predicate} RETURNING id`)
        .bind(...owner, ...authority.bindings(new Date().toISOString())),
      db.prepare(`DELETE FROM instance_settings WHERE key = ? AND updated_by = ?
        AND NOT EXISTS (SELECT 1 FROM member_playlists WHERE id = ?)`)
        .bind(playlistCoverSlotPrefix + id, accountId, id),
    ]);
    if (!deleted.results[0]) throw conflict();
    return { outcome: 'applied', deletedPlaylistId: id };
  }
  if (!changedOrder && name === playlist.name && description === playlist.description) {
    const stillCurrent = await db.prepare(`SELECT 1 AS current FROM member_playlists WHERE ${scope} AND ${authority.predicate}`)
      .bind(...owner, ...authority.bindings(new Date().toISOString())).first();
    if (!stillCurrent) throw conflict();
    return { outcome: 'noop', playlist, addedTrackIds, noopTrackIds };
  }

  const positions = new Map(playlist.tracks.map(track => [track.id, track.sortOrder]));
  const newIds = mode === 'replace' ? ordered.filter(track => !positions.has(track)) : addedTrackIds;
  const encoded = JSON.stringify(newIds);
  const plan = await prepareTrackAdmission(sourceContext ?? {}, newIds, { requireAll: true });
  const time = new Date().toISOString();
  const active = authority.bindings(time);
  const playlistAuthority = `EXISTS (SELECT 1 FROM member_playlists WHERE ${scope} AND ${authority.predicate})`;
  const statements = admissionStatements(db, plan, time, {
    predicate: playlistAuthority, bindings: [...owner, ...active],
  });
  const references = trackReferenceScope(encoded);
  const guard = `${playlistAuthority} AND ${references.predicate}`;
  const guardArgs = [...owner, ...active, ...references.bindings];
  if (changedOrder) {
    const removed = current.filter(track => !next.has(track));
    if (removed.length) {
      statements.push(db.prepare(`DELETE FROM member_playlist_items WHERE playlist_id = ?
        AND track_id IN (SELECT value FROM json_each(?)) AND ${guard}`).bind(id, JSON.stringify(removed), ...guardArgs));
    }
    // Deletions leave gaps. Append after the last retained position. Only a
    // legacy full-order replacement may explicitly reposition existing rows.
    const retained = current.filter(track => next.has(track));
    const start = retained.length ? positions.get(retained.at(-1)) + 1 : 0;
    const append = start + newIds.length <= 0x7fffffff && retained.every((track, i) => ordered[i] === track);
    const changes = append ? newIds.map((track, i) => [track, start + i])
      : ordered.flatMap((track, i) => positions.get(track) === i ? [] : [[track, i]]);
    if (changes.length) {
      statements.push(db.prepare(`INSERT INTO member_playlist_items (playlist_id, track_id, sort_order, added_at)
        SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), ? FROM json_each(?) WHERE ${guard}
        ON CONFLICT(playlist_id, track_id) DO UPDATE SET sort_order = excluded.sort_order`)
        .bind(id, time, JSON.stringify(changes), ...guardArgs));
    }
  }
  const updateIndex = statements.length;
  statements.push(db.prepare(`UPDATE member_playlists SET name = ?, description = ?, revision = revision + 1, updated_at = ?
    WHERE ${scope} AND ${authority.predicate} AND ${references.predicate} RETURNING id`)
    .bind(name, description, time, ...guardArgs));
  const results = await db.batch([...statements, ...playlistDetailStatements(db, accountId, id)]);
  if (!results[updateIndex].results[0]) {
    await assertWriteAuthority(db, authority);
    const live = results[updateIndex + 1].results[0];
    if (!live) throw notFound();
    if (live.revision !== expectedRevision) throw conflict();
    if (!await confirmedTracks(db, encoded)) {
      await assertRegistrationSourceCurrent(db, plan);
      throw new InstanceRequestError('TRACK_NOT_FOUND', 404, 'Track not found');
    }
    throw conflict();
  }
  await finishAdmission(sourceContext, plan);
  return { outcome: 'applied', ...await playlistDetail(results.slice(updateIndex + 1), sourceContext), addedTrackIds, noopTrackIds };
}
