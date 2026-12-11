import { SourceError, formatUnifiedTrack } from '../registry.js';

export function parseLoudnessPair(input) {
  const rawGain = input?.trackGainDb !== undefined ? input.trackGainDb : input?.replaygainTrackDb;
  const rawPeak = input?.trackPeak !== undefined ? input.trackPeak : input?.replaygainTrackPeak;
  if (rawGain === undefined && rawPeak === undefined) {
    return { provided: false, clear: false, trackGainDb: null, trackPeak: null };
  }
  if (rawGain === null && rawPeak === null) {
    return { provided: true, clear: true, trackGainDb: null, trackPeak: null };
  }
  if (typeof rawGain !== 'number' || !Number.isFinite(rawGain) || rawGain < -60 || rawGain > 30
    || typeof rawPeak !== 'number' || !Number.isFinite(rawPeak) || rawPeak <= 0 || rawPeak > 16) {
    throw new SourceError('INVALID_REQUEST', 'Invalid track loudness properties', 400);
  }
  return { provided: true, clear: false, trackGainDb: rawGain, trackPeak: rawPeak };
}

export function upsertTrackAudioPropertiesStatement(db, trackId, trackGainDb, trackPeak, recordingVersion, now, { requireCurrentRecording = false } = {}) {
  const requiresTrack = requireCurrentRecording
    ? `WHERE EXISTS (
      SELECT 1 FROM tracks
      WHERE id = ? AND source = 'local' AND availability <> 'deleted' AND recording_version = ?
    )`
    : 'WHERE true';
  const guardBindings = requireCurrentRecording ? [trackId, recordingVersion] : [];
  return db.prepare(`
    INSERT INTO track_audio_properties (
      track_id, replaygain_track_db, replaygain_track_peak, object_generation, updated_at
    ) SELECT ?, ?, ?, ?, ? ${requiresTrack}
    ON CONFLICT(track_id) DO UPDATE SET
      replaygain_track_db = excluded.replaygain_track_db,
      replaygain_track_peak = excluded.replaygain_track_peak,
      object_generation = excluded.object_generation,
      updated_at = excluded.updated_at
  `).bind(trackId, trackGainDb, trackPeak, recordingVersion || null, now, ...guardBindings);
}

export async function updateLocalTrackLoudness(ctx, id, payload = {}) {
  const db = ctx?.db;
  if (!db?.prepare || !db?.batch) throw new SourceError('INTERNAL_ERROR', 'Database binding with batch() is required', 500);

  const loudness = parseLoudnessPair(payload);
  if (!loudness.provided || loudness.clear) {
    throw new SourceError('INVALID_REQUEST', 'Track loudness properties are required', 400);
  }
  const existing = await db.prepare(`
    SELECT id, recording_version, updated_at
    FROM tracks
    WHERE id = ? AND source = 'local' AND availability <> 'deleted'
  `).bind(id).first();
  if (!existing) return null;

  const expectedVersion = payload.expectedRecordingVersion;
  if (expectedVersion !== undefined && expectedVersion !== existing.recording_version) {
    throw new SourceError('CONFLICT', 'The track audio version changed', 409);
  }

  const now = new Date(Math.max(Date.now(), Date.parse(existing.updated_at) + 1)).toISOString();
  const statements = [
    upsertTrackAudioPropertiesStatement(
      db,
      id,
      loudness.trackGainDb,
      loudness.trackPeak,
      existing.recording_version,
      now,
      { requireCurrentRecording: true },
    ),
    db.prepare(`
      UPDATE tracks
      SET replaygain_track_db = ?, replaygain_track_peak = ?, updated_at = ?
      WHERE id = ? AND source = 'local' AND availability <> 'deleted' AND recording_version = ?
      RETURNING id
    `).bind(loudness.trackGainDb, loudness.trackPeak, now, id, existing.recording_version),
  ];

  const results = await db.batch(statements);
  if (!results.at(-1)?.results?.[0]) {
    throw new SourceError('CONFLICT', 'The track audio version changed', 409);
  }

  const updated = await db.prepare('SELECT * FROM tracks WHERE id = ?').bind(id).first();
  return formatUnifiedTrack(updated);
}
