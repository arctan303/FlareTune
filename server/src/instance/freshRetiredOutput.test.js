import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BASELINE_STATEMENTS } from './baseline.generated.js';

test('v1.1.0 baseline omits retired xiaomi output table and extension while keeping active integrations', t => {
  const fresh = new DatabaseSync(':memory:');
  t.after(() => fresh.close());
  fresh.exec('PRAGMA foreign_keys = ON');
  for (const stmt of BASELINE_STATEMENTS) fresh.exec(stmt);
  assert.equal(fresh.prepare("SELECT name FROM sqlite_schema WHERE name = 'xiaomi_connections'").get(), undefined);
  assert.equal(fresh.prepare("SELECT id FROM extensions WHERE id = 'xiaomi'").get(), undefined);
  assert.deepEqual(
    fresh.prepare('SELECT id FROM extensions ORDER BY id').all().map(r => r.id),
    ['ai-gateway', 'kugou', 'local', 'lyrics-workbench', 'subsonic', 'youtube'],
  );
  assert.deepEqual(fresh.prepare('PRAGMA foreign_key_check').all(), []);
});
