import test from 'node:test';
import assert from 'node:assert/strict';
import { mergePersistedUISettings } from './useUIStore.js';

test('retired player-mode and immersive preferences in old storage are silently ignored', () => {
  const current = { compactPlayerPlacement: 'dock', playerMode: undefined };
  const stored = {
    playerMode: 'cinematic',
    immersiveBgMode: 'scenery',
    immersiveControlsPinned: true,
    immersiveAmbientEnabled: false,
    immersiveAmbientIntensity: 'subtle',
    compactPlayerPlacement: 'sidebar',
  };
  const merged = mergePersistedUISettings(stored, current);
  assert.deepEqual(merged, { compactPlayerPlacement: 'sidebar', playerMode: undefined });
  assert.equal('setPlayerMode' in merged, false);
  assert.equal('immersiveBgMode' in merged, false);
});
