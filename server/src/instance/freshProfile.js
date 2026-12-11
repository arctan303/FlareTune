import { isUiLanguage, normalizeUiLanguage } from '../../../shared/uiLanguages.js';
import { InstanceRequestError } from './freshAuth.js';
import { readBoundedJson } from './httpSecurity.js';
import { isListeningPreference, normalizeListeningPreferences } from '../../../shared/listeningPreferences.js';

const languagePrefix = 'account.ui_language.';
const listeningPreferencesPrefix = 'account.listening_preferences.';
const liveSession = `EXISTS (SELECT 1 FROM account_sessions s
  JOIN accounts a USING (account_id) JOIN account_credentials c USING (account_id)
  WHERE s.account_id = ? AND s.token_hash = ? AND s.mode = 'normal'
    AND s.revoked_at IS NULL AND s.expires_at > ? AND a.status = 'active' AND c.must_change_password = 0)`;

const invalid = message => new InstanceRequestError('INVALID_REQUEST', 400, message);
const unauthorized = () => new InstanceRequestError('UNAUTHORIZED', 401, 'Sign in first');

export async function readFreshUiLanguage(db, accountId) {
  const row = await db.prepare('SELECT value_json FROM instance_settings WHERE key = ?')
    .bind(languagePrefix + accountId).first();
  try { return normalizeUiLanguage(JSON.parse(row?.value_json)); }
  catch { return 'auto'; }
}

export async function handleFreshListeningPreferences(request, { db, session, accountId }, success) {
  if (session?.mode !== 'normal' || !accountId || session.account?.accountId !== accountId) throw unauthorized();
  const key = listeningPreferencesPrefix + accountId;
  if (request.method === 'GET') {
    const row = await db.prepare('SELECT value_json FROM instance_settings WHERE key = ?').bind(key).first();
    return success({ preferences: normalizeListeningPreferences(row ? JSON.parse(row.value_json) : null) });
  }

  const body = await readBoundedJson(request, 1024);
  const entries = Object.entries(body);
  if (entries.length !== 1 || !isListeningPreference(...entries[0])) throw invalid('Invalid listening preference');
  const [field, value] = entries[0];
  const now = new Date().toISOString();
  const result = await db.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    SELECT ?, ?, 1, ?, ? WHERE ${liveSession}
    ON CONFLICT(key) DO UPDATE SET value_json = json_set(instance_settings.value_json, ?, json(?)),
      revision = instance_settings.revision + 1, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
    .bind(key, JSON.stringify(body), now, accountId, accountId, session.tokenHash, now, `$.${field}`, JSON.stringify(value)).run();
  if (result.meta?.changes !== 1) throw unauthorized();
  return success({ [field]: value });
}

export async function handleFreshProfile(request, url, { db, session, accountId }, success) {
  const field = url.pathname === '/api/account/profile' ? 'displayName'
    : url.pathname === '/api/account/ui-language' ? 'uiLanguage' : null;
  if (!field || request.method !== 'PATCH') return null;
  if (session?.mode !== 'normal' || !accountId || session.account?.accountId !== accountId) throw unauthorized();

  const body = await readBoundedJson(request, 4 * 1024);
  if (Object.keys(body).length !== 1 || !Object.hasOwn(body, field)) throw invalid('Invalid profile fields');
  const { tokenHash } = session;
  const now = new Date().toISOString();

  if (field === 'uiLanguage') {
    const { uiLanguage } = body;
    if (!isUiLanguage(uiLanguage)) throw invalid('Invalid interface language');
    const result = await db.prepare(`INSERT INTO instance_settings
      (key, value_json, revision, updated_at, updated_by)
      SELECT ?, ?, 1, ?, ? WHERE ${liveSession}
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json,
        revision = instance_settings.revision + 1, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .bind(languagePrefix + accountId, JSON.stringify(uiLanguage), now, accountId, accountId, tokenHash, now).run();
    if (result.meta?.changes !== 1) throw unauthorized();
    return success({ uiLanguage });
  }

  if (typeof body.displayName !== 'string') throw invalid('Invalid display name');
  const displayName = body.displayName.trim();
  if (displayName.length > 80 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(body.displayName)) throw invalid('Invalid display name');
  const row = await db.prepare(`UPDATE accounts SET display_name = ?, updated_at = CASE WHEN updated_at >= ?
    THEN strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds') ELSE ? END
    WHERE account_id = ? AND ${liveSession} RETURNING username, display_name, role`)
    .bind(displayName, now, now, accountId, accountId, tokenHash, now).first();
  if (!row) throw unauthorized();
  return success({ user: { accountId, username: row.username, displayName: row.display_name, role: row.role } });
}
