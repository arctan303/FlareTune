import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

const song = id => ({ id, audio_url: `/${id}.mp3` });
function fixture() {
  let auth = { initialized: true, authenticated: true, user: { accountId: 'A', role: 'member' }, csrfToken: 'A' };
  const reads = [], listeners = new Set(), readyStates = [], writes = [];
  let state = { playlist: [song('preserved')], currentSong: song('preserved'), currentIndex: 0, progress: 0, duration: 0,
    isPlaying: true, queueContextReady: false,
    setQueueContextReady(ready) { readyStates.push(ready); state = { ...state, queueContextReady: ready }; },
  };
  const playerStore = { getState: () => state,
    setState(patch) { const previous = state; state = { ...state, ...patch }; for (const listener of [...listeners]) listener(state, previous); },
    subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback); },
  };
  const uiStore = selector => selector({ authSession: auth });
  uiStore.getState = () => ({ authSession: auth });
  const hook = createBackgroundModuleHarness({ file: new URL('./usePlayerContext.js', import.meta.url),
    render: exports => exports.usePlayerContext({ current: null }), modules: {
      '../store/usePlayerStore': { usePlayerStore: playerStore }, '../store/useUIStore': { useUIStore: uiStore },
      '../utils': { getApiBaseUrl: () => '', hydratePlayableSong: value => value },
      '../resolveSongs': { repairSongLanguages: async songs => ({ songs, repairedSongIds: [], unresolvedSongIds: [] }) },
      '../playerContext': { readPlayerContext: () => new Promise(resolve => reads.push(resolve)),
        clearPlayerContext: async () => {}, writePlayerContext: async (payload) => { writes.push(payload); return payload; },
        updatePlayerPosition: async () => {},
        patchPlayerContextSongMetadata: async () => {}, claimPlayerContext: async () => {} },
    }, globals: { AbortController,
      window: { addEventListener() {}, removeEventListener() {} }, document: { addEventListener() {}, removeEventListener() {} },
    },
  });
  return { hook, reads, readyStates, writes, get state() { return state; },
    account(accountId) { auth = { ...auth, user: { ...auth.user, accountId }, csrfToken: accountId }; },
    answer(index, id) { reads[index](id ? { queue: [song(id)], currentSongId: id, position: 23, duration: 100 } : null); },
    answerContext(index, context) { reads[index](context); },
    setState(patch) { playerStore.setState(patch); },
  };
}

test('context readiness belongs to the restored account; switching accounts closes the queue gate immediately', async t => {
  const f = fixture(); t.after(() => f.hook.unmount());
  assert.equal(f.hook.render().isPlayerContextReady, false);
  f.answer(0, 'a'); await flushBackgroundAsync();
  assert.equal(f.hook.render().isPlayerContextReady, true);
  assert.equal(f.state.queueContextReady, true);
  assert.equal(f.state.currentSong.id, 'a');
  f.account('B');
  assert.equal(f.hook.render().isPlayerContextReady, false);
  assert.equal(f.state.queueContextReady, false);
  f.account('C'); f.hook.render();
  f.answer(1, 'stale-b'); await flushBackgroundAsync();
  assert.equal(f.state.currentSong.id, 'a', 'a retired restore cannot replace the preserved queue');
  assert.equal(f.state.queueContextReady, false);
  f.answer(2, 'c'); await flushBackgroundAsync();
  assert.equal(f.hook.render().isPlayerContextReady, true);
  assert.equal(f.state.currentSong.id, 'c');
  assert.equal(f.state.isPlaying, false);
  assert.equal(f.state.shouldAutoPlay, false);
  f.hook.unmount();
  assert.equal(f.state.queueContextReady, false);
});

test('a restore response arriving before the account-change render cannot publish an old queue or ready flag', async t => {
  const f = fixture(); t.after(() => f.hook.unmount());
  f.hook.render(); f.account('B');
  f.answer(0, 'stale-a'); await flushBackgroundAsync();
  assert.equal(f.state.currentSong.id, 'preserved');
  assert.equal(f.state.queueContextReady, false);
  assert.equal(f.hook.render().isPlayerContextReady, false);
  f.answer(1, null); await flushBackgroundAsync();
  assert.equal(f.hook.render().isPlayerContextReady, true);
  assert.equal(f.state.currentSong.id, 'preserved');
});

test('refresh restore keeps duplicate queue copies and exact currentIndex, and writes on same-id copy switch', async t => {
  const f = fixture(); t.after(() => f.hook.unmount());
  f.hook.render();
  const a1 = song('a'), b = song('b'), a2 = song('a');
  f.answerContext(0, {
    queue: [a1, b, a2], currentSongId: 'a', currentIndex: 2, position: 18, duration: 200,
  });
  await flushBackgroundAsync();
  assert.equal(f.hook.render().isPlayerContextReady, true);
  assert.deepEqual(f.state.playlist.map(item => item.id), ['a', 'b', 'a']);
  assert.equal(f.state.playlist.length, 3);
  assert.equal(f.state.currentIndex, 2);
  assert.equal(f.state.currentSong, a2);
  assert.equal(f.state.playlist[f.state.currentIndex]?.id, f.state.currentSong.id);

  // Switching to the first copy of the same id leaves song id and queue signature unchanged:
  // currentIndex change alone must trigger a context write.
  f.writes.length = 0;
  f.setState({ currentSong: f.state.playlist[0], currentIndex: 0 });
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].currentSongId, 'a');
  assert.equal(f.writes[0].currentIndex, 0);
});

test('refresh restore falls back to first matching id for legacy context without currentIndex', async t => {
  const f = fixture(); t.after(() => f.hook.unmount());
  f.hook.render();
  f.answerContext(0, {
    queue: [song('a'), song('b'), song('a')], currentSongId: 'a', position: 10, duration: 90,
  });
  await flushBackgroundAsync();
  f.hook.render();
  assert.equal(f.state.playlist.length, 3);
  assert.equal(f.state.currentIndex, 0);
  assert.equal(f.state.playlist[f.state.currentIndex]?.id, f.state.currentSong.id);
});
