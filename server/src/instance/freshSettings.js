import { InstanceRequestError } from './freshAuth.js';
import { isValidLyricTranslationTarget } from '../../../shared/lyricSources.js';
import { isChineseScript, isLyricAiProfileId, normalizeLyricPolicy } from './lyrics/policy.js';

const settingKeys = new Set(['instance.name', 'cors.allowed_origins']);
const invalid = message => new InstanceRequestError('INVALID_REQUEST', 400, message);

function verifiedOrigin(value) {
  if (typeof value !== 'string' || value.length > 255) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.origin === value;
  } catch {
    return false;
  }
}

function settingValue(key, value) {
  if (key === 'instance.name') {
    if (typeof value !== 'string' || !value.trim() || value.length > 80) throw invalid('Invalid instance name');
    return value.trim();
  }
  if (!Array.isArray(value) || value.length > 32 || new Set(value).size !== value.length || !value.every(verifiedOrigin)) {
    throw invalid('Invalid allowed origins');
  }
  return value;
}

function dto(row) {
  return { value: JSON.parse(row.value_json), revision: row.revision, updatedAt: Date.parse(row.updated_at) };
}

export async function readFreshSettings(db) {
  const { results } = await db.prepare("SELECT key, value_json, revision, updated_at FROM instance_settings WHERE key IN ('instance.name', 'cors.allowed_origins')").all();
  return { settings: Object.fromEntries(results.map(row => [row.key, dto(row)])) };
}

export async function allowsFreshOrigin(db, origin) {
  if (!verifiedOrigin(origin) || !db?.prepare) return false;
  try {
    const row = await db.prepare("SELECT value_json FROM instance_settings WHERE key = 'cors.allowed_origins'").first();
    const origins = JSON.parse(row?.value_json ?? '[]');
    return Array.isArray(origins) && origins.includes(origin);
  } catch {
    return false;
  }
}

export async function writeFreshSetting(db, session, { key, value, expectedRevision }, now = Date.now()) {
  if (!settingKeys.has(key) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw invalid('Invalid setting revision');
  const encoded = JSON.stringify(settingValue(key, value));
  const time = new Date(now).toISOString();
  const { results } = await db.prepare(`UPDATE instance_settings
    SET value_json = ?, revision = revision + 1, updated_at = ?, updated_by = ?
    WHERE key = ? AND revision = ? AND EXISTS (
      SELECT 1 FROM account_sessions s JOIN accounts a USING (account_id)
      JOIN account_credentials c USING (account_id)
      WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?
        AND s.mode = 'normal' AND a.status = 'active' AND a.role = 'admin' AND c.must_change_password = 0
    ) RETURNING value_json, revision, updated_at`)
    .bind(encoded, time, session.account.accountId, key, expectedRevision, session.tokenHash, time).all();
  if (!results[0]) throw new InstanceRequestError('CONFLICT', 409, 'Setting or administrator authority changed');
  return { key, ...dto(results[0]) };
}

export async function readFreshLyricSettings(db) {
  const row = await db.prepare("SELECT value_json, revision FROM instance_settings WHERE key = 'lyrics.ai'").first();
  return { value: normalizeLyricPolicy(row ? JSON.parse(row.value_json) : {}), revision: row?.revision ?? 0 };
}

export async function writeFreshLyricSettings(db, session, { value, expectedRevision }) {
  const { onlineEnabled, completionEnabled, targetLanguage, aiProfileId, thinkingEnabled, chineseScript } = value || {};
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || typeof onlineEnabled !== 'boolean'
    || typeof completionEnabled !== 'boolean' || !isValidLyricTranslationTarget(targetLanguage)
    || (chineseScript !== undefined && !isChineseScript(chineseScript))
    || (thinkingEnabled !== undefined && typeof thinkingEnabled !== 'boolean')
    || (aiProfileId !== undefined && aiProfileId !== null && !isLyricAiProfileId(aiProfileId))) {
    throw invalid('Invalid lyric settings');
  }
  const current = await readFreshLyricSettings(db);
  const next = { ...current.value, onlineEnabled, completionEnabled, targetLanguage,
    ...(chineseScript !== undefined && { chineseScript }),
    ...(thinkingEnabled !== undefined && { thinkingEnabled }),
    ...(aiProfileId !== undefined && { aiProfileId }) };
  const now = new Date().toISOString();
  const write = db.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    SELECT 'lyrics.ai', ?, 1, ?, ? WHERE COALESCE((SELECT revision FROM instance_settings WHERE key = 'lyrics.ai'), 0) = ?
      AND EXISTS (SELECT 1 FROM account_sessions s JOIN accounts a USING (account_id)
        JOIN account_credentials c USING (account_id) WHERE s.token_hash = ? AND s.account_id = ?
          AND s.revoked_at IS NULL AND s.expires_at > ? AND s.mode = 'normal'
          AND a.status = 'active' AND a.role = 'admin' AND c.must_change_password = 0)
      AND (? IS NULL OR EXISTS (SELECT 1 FROM ai_model_profiles WHERE id = ? AND purpose = 'lyrics_translation'))
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, revision = instance_settings.revision + 1,
      updated_at = excluded.updated_at, updated_by = excluded.updated_by
    RETURNING revision`)
    .bind(JSON.stringify(next), now, session.account.accountId, expectedRevision, session.tokenHash, session.account.accountId, now,
      next.aiProfileId ?? null, next.aiProfileId ?? null);
  // Invalidate catalog snapshots only after an accepted display change.
  const { results } = next.chineseScript === current.value.chineseScript ? await write.all()
    : (await db.batch([write, db.prepare('UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1 AND changes() = 1')]))[0];
  if (!results[0]) throw new InstanceRequestError('CONFLICT', 409, 'Lyric settings or administrator authority changed');
  return { value: next, revision: results[0].revision };
}
