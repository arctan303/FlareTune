import { DatabaseSync } from 'node:sqlite';
import { BASELINE_STATEMENTS } from '../baseline.generated.js';

export const stamp = '2026-01-01T00:00:00.000Z';
export const trackId = 'trk_loc_lyric_fixture';
const secret = 'fixture-only-native-lyrics-signing-secret';
export const newRevision = { expectedRevision: 0, etag: null, recordingVersion: 'audio-1' };
export function fixture(t, language = 'en') {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  for (const id of ['reader', 'listener']) {
    sqlite.prepare(`INSERT INTO accounts(account_id, username, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, 'member', ?, ?)`).run(id, id, id, stamp, stamp);
    sqlite.prepare(`INSERT INTO account_credentials(account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
      VALUES (?, 'fixture', 1, 'salt', 'hash', ?)`).run(id, stamp);
    sqlite.prepare(`INSERT INTO account_sessions(token_hash, account_id, csrf_token, mode, created_at, expires_at)
      VALUES (?, ?, 'csrf', 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(`${id}-key`, id, stamp);
  }
  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, language, created_at, updated_at)
    VALUES (?, 'local', 'fixture', 'audio-1', 'Fixture', ?, ?, ?)`).run(trackId, language, stamp, stamp);
  sqlite.prepare("INSERT INTO instance_settings (key, value_json, revision, updated_at) VALUES ('lyrics.ai', ?, 1, ?)")
    .run('{"onlineEnabled":false}', stamp);
  const db = { beforeQuery: null, async batch(statements) {
    sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.all());
      sqlite.exec('COMMIT');
      return results;
    } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  }, prepare(sql) {
    db.beforeQuery?.(sql);
    const statement = sqlite.prepare(sql);
    return { async first() { return statement.get(); }, bind(...params) {
      return {
        async first() { return statement.get(...params); },
        async all() { return { results: statement.all(...params) }; },
        async run() { return { meta: { changes: Number(statement.run(...params).changes) } }; },
      };
    } };
  } };
  const files = new Map();
  const bucket = {
    beforePut: null,
    async get(key) {
      const file = files.get(key);
      return file ? { etag: file.etag, size: file.text.length, text: async () => file.text } : null;
    },
    async put(key, text, { onlyIf } = {}) {
      if (onlyIf?.etagDoesNotMatch === '*' && files.has(key)) return null;
      await bucket.beforePut?.();
      const etag = crypto.randomUUID();
      files.set(key, { text, etag });
      return { etag };
    },
    async delete(key) { files.delete(key); },
  };
  const content = id => ({ db, env: { MEDIA_BUCKET: bucket, SETUP_SECRET: secret }, accountId: id,
    session: { mode: 'normal', tokenHash: `${id}-key`, account: { accountId: id, role: 'member' } } });
  const current = () => sqlite.prepare('SELECT * FROM lyric_records WHERE track_id = ?').get(trackId);
  return { sqlite, files, bucket, current, first: content('reader'), second: content('listener') };
}
