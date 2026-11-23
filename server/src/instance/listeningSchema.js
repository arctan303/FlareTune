import { readSchemaInventory } from './schemaInventory.js';

const objects = [
  'offline_device_proofs', 'ft_music_offline_account_deleted', 'Member_Offline_Play_Keys',
  'ft_music_offline_local_dedupe', 'ft_music_offline_external_dedupe',
  'ft_music_offline_local_key', 'ft_music_offline_external_key',
  'Song_Audio_Properties', 'idx_songs_audio_pending',
];

export function hasListeningObjects(rows) {
  const names = new Set((rows || []).map(row => row.name));
  return objects.every(name => names.has(name));
}

export async function listeningSchemaReady(db) {
  const { schema } = await readSchemaInventory(db, Date.now(), true);
  return hasListeningObjects(schema.results);
}
