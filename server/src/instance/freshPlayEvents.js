import { formatUnifiedTrack } from '../sources/registry.js';
import { unavailableYouTubeTrackState, YOUTUBE_EXTENSION_ID } from '../sources/youtube/extension-store.js';
import { isColdSourceId, prepareExternalRegistration, registrationStatements } from './externalTrackRegistration.js';
import { InstanceRequestError } from './freshAuth.js';

const invalid = () => new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid playback event request');
const activeSession = `EXISTS (SELECT 1 FROM account_sessions s JOIN accounts a USING (account_id)
  JOIN account_credentials c USING (account_id)
  WHERE s.token_hash = ? AND s.account_id = ? AND s.mode = 'normal' AND s.revoked_at IS NULL AND s.expires_at > ?
    AND a.status = 'active' AND c.must_change_password = 0)`;

function eventRows(events) {
  if (!Array.isArray(events) || events.length > 25) throw invalid();
  const ids = new Set();
  return events.map(event => {
    const { eventId, trackId, playedAt } = event ?? {};
    if (typeof eventId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(eventId) || ids.has(eventId)
      || typeof trackId !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/u.test(trackId)
      || !Number.isSafeInteger(playedAt) || playedAt < 1 || playedAt > Date.UTC(9999, 11, 31)) throw invalid();
    ids.add(eventId);
    return { eventId, trackId, playedAt: new Date(playedAt).toISOString() };
  });
}

export async function recordPlaybackEvents(db, session, body, now = Date.now(), { sourceContext, onNewPlayedTracks } = {}) {
  const { accountId } = session.account;
  const events = eventRows(body.events);
  const received = new Date(now).toISOString();
  const encoded = JSON.stringify(events);
  const submitted = `SELECT json_extract(value, '$.eventId') AS event_id,
    json_extract(value, '$.trackId') AS track_id, json_extract(value, '$.playedAt') AS played_at FROM json_each(?)`;
  const newEvent = `NOT EXISTS (SELECT 1 FROM member_play_events saved WHERE saved.account_id = ? AND saved.event_id = event.event_id)`;
  let plan;
  if (sourceContext && events.some(event => isColdSourceId(event.trackId))) {
    const { results = [] } = await db.prepare(`SELECT event.track_id FROM (${submitted}) event WHERE ${newEvent}`)
      .bind(encoded, accountId).all();
    plan = await prepareExternalRegistration(db, results.map(row => row.track_id), sourceContext);
  }
  const active = [session.tokenHash, accountId, sourceContext ? new Date(Math.max(now, Date.now())).toISOString() : received];
  const registration = plan ? registrationStatements(db, plan, received, {
    predicate: `${activeSession} AND EXISTS (SELECT 1 FROM (${submitted}) event
      WHERE event.track_id = proof.track_id AND ${newEvent})`,
    bindings: [...active, encoded, accountId],
  }) : [];
  const results = await db.batch([
    ...registration,
    db.prepare(`INSERT INTO member_play_events (account_id, event_id, track_id, played_at, received_at)
      SELECT ?, event.event_id, event.track_id, event.played_at, ? FROM (${submitted}) event
      JOIN tracks t ON t.id = event.track_id WHERE ${activeSession}
      AND (t.source = 'local' OR (t.cataloged_at IS NOT NULL AND t.source_verified_at IS NOT NULL))
      ON CONFLICT(account_id, event_id) DO NOTHING RETURNING event_id`)
      .bind(accountId, received, encoded, ...active),
    db.prepare(`SELECT stored.event_id, stored.track_id, stored.played_at FROM member_play_events stored
      JOIN (${submitted}) event USING (event_id) WHERE stored.account_id = ?`).bind(encoded, accountId),
    db.prepare(`SELECT ${activeSession} AS allowed`).bind(...active),
  ]);
  const [inserted, existing, auth] = results.slice(registration.length);
  if (auth.results[0]?.allowed !== 1) throw new InstanceRequestError('UNAUTHORIZED', 401, 'Session is no longer active');
  const byId = new Map(existing.results.map(row => [row.event_id, row]));
  const acceptedEventIds = [];
  const deferredEventIds = [];
  const rejectedEventIds = [];
  for (const event of events) {
    const row = byId.get(event.eventId);
    if (!row) deferredEventIds.push(event.eventId);
    else if (row.track_id !== event.trackId || row.played_at !== event.playedAt) rejectedEventIds.push(event.eventId);
    else acceptedEventIds.push(event.eventId);
  }
  if (onNewPlayedTracks && inserted.results.length) {
    const recorded = new Set(inserted.results.map(row => row.event_id));
    const trackIds = [...new Set(events.filter(event => recorded.has(event.eventId) && isColdSourceId(event.trackId))
      .map(event => event.trackId))];
    if (trackIds.length) onNewPlayedTracks(trackIds);
  }
  return { recorded: inserted.results.length, acceptedEventIds, deferredEventIds, rejectedEventIds };
}

function boundedParameter(params, key, maximum, fallback) {
  const values = params.getAll(key);
  if (!values.length) return fallback;
  const number = Number(values[0]);
  if (values.length !== 1 || !/^\d{1,2}$/u.test(values[0]) || number < 1 || number > maximum) throw invalid();
  return number;
}

export async function readPlaybackEvents(db, accountId, params, now = Date.now(), sourceContext) {
  const limit = boundedParameter(params, 'limit', 50, 20);
  const days = boundedParameter(params, 'days', 30, null);
  const summary = params.get('view') === 'summary';
  const window = days ? { days, from: now - days * 86_400_000, to: now } : null;
  const counts = window
    ? `SELECT track_id, COUNT(*) AS play_count, MAX(played_at) AS last_played_at FROM member_play_events
      WHERE account_id = ? AND played_at BETWEEN ? AND ? GROUP BY track_id`
    : 'SELECT track_id, play_count, last_played_at FROM member_track_plays WHERE account_id = ?';
  const args = window ? [accountId, new Date(window.from).toISOString(), new Date(window.to).toISOString()] : [accountId];
  const ranking = db.prepare(`SELECT t.*, p.play_count, p.last_played_at,
      e.enabled AS extension_enabled, e.status AS extension_status
    FROM (${counts}) p JOIN tracks t ON t.id = p.track_id
    LEFT JOIN extensions e ON e.id = t.source AND e.kind = 'source'
    ORDER BY p.play_count DESC, p.last_played_at DESC, p.track_id ASC LIMIT ?`).bind(...args, limit);
  const statements = summary ? [ranking] : [ranking, db.prepare(counts).bind(...args)];
  const [ranked, all] = await db.batch(statements);
  const youtubeState = sourceContext && ranked.results.some(track => track.source === YOUTUBE_EXTENSION_ID)
    ? await unavailableYouTubeTrackState(sourceContext) : undefined;
  const tracks = ranked.results.map(row => ({
    ...formatUnifiedTrack(row, row.source === 'local' ? undefined : (row.source === YOUTUBE_EXTENSION_ID && youtubeState) || {
      enabled: row.extension_enabled === 1, status: row.extension_status,
    }),
    playCount: row.play_count,
    lastPlayedAt: Date.parse(row.last_played_at),
  }));
  const data = { tracks, ...(window ? { window } : {}) };
  if (summary) return data;
  return {
    ...data,
    playCounts: Object.fromEntries(all.results.map(row => [row.track_id, row.play_count])),
    totalUniqueSongs: all.results.length,
    totalPlays: all.results.reduce((total, row) => total + row.play_count, 0),
  };
}
