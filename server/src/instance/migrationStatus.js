import { hasHotpathObjects } from './hotpathSchema.js';
import { hasExternalMusicObjects } from './externalMusicSchema.js';
import { hasListeningConcurrencyObjects, hasListeningObjects } from './listeningSchema.js';
import { readAccountLibraryColumns } from './accountLibrarySchema.js';

const supplements = [
  ['ai_protocols', ['ai_profile_protocols']],
  ['user_images', ['user_images', 'user_image_refs']],
  ['ai_feature_models', ['ai_feature_models']],
  ['google_login', ['google_login_config', 'account_google_bindings', 'google_login_transactions']],
  ['google_native_handoff', ['google_native_handoffs']],
];

export async function getSupplementalMigrationStatus(db) {
  const result = await db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger', 'index', 'view')").all();
  const names = new Set((result.results || []).map(row => row.name));
  const supplementalMigrations = supplements.map(([id, tables]) => ({ id, ready: tables.every(name => names.has(name)) }));
  supplementalMigrations.push({ id: 'hotpath_counts', ready: hasHotpathObjects(result.results) });
  supplementalMigrations.push({ id: 'external_music', ready: hasExternalMusicObjects(result.results) });
  supplementalMigrations.push({ id: 'listening_metadata', ready: hasListeningObjects(result.results) });
  supplementalMigrations.push({ id: 'listening_concurrency', ready: hasListeningConcurrencyObjects(result.results) });
  const library = await readAccountLibraryColumns(db);
  supplementalMigrations.push({ id: 'mixed_account_library', ready: library.items && library.revision });
  return { supplementalPending: supplementalMigrations.some(item => !item.ready), supplementalMigrations };
}
