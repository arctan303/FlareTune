import { readSchemaInventory } from './schemaInventory.js';

const objects = [
  'offline_device_proofs', 'ft_music_offline_account_deleted', 'Member_Offline_Play_Keys',
  'ft_music_offline_local_dedupe', 'ft_music_offline_external_dedupe',
  'ft_music_offline_local_key', 'ft_music_offline_external_key',
  'Song_Audio_Properties', 'idx_songs_audio_pending',
];
const concurrencyObjects = [
  'Member_Android_Play_Ranges', 'idx_android_play_range_end',
  'ft_music_android_range_dedupe', 'ft_music_android_range_merge',
  'ft_music_android_local_dedupe', 'ft_music_android_external_dedupe',
  'ft_music_android_local_range', 'ft_music_android_external_range',
  'idx_songs_audio_claim',
];

function hasObjects(rows, expected) {
  const names = new Set((rows || []).map(row => row.name));
  return expected.every(name => names.has(name));
}

export const hasListeningObjects = rows => hasObjects(rows, objects);
export const hasListeningConcurrencyObjects = rows => hasObjects(rows, [...objects, ...concurrencyObjects]);

export async function listeningSchemaReady(db) {
  const { schema } = await readSchemaInventory(db, Date.now(), true);
  return hasListeningObjects(schema.results);
}

export async function listeningConcurrencyReady(db) {
  const { schema } = await readSchemaInventory(db, Date.now(), true);
  return hasListeningConcurrencyObjects(schema.results);
}
