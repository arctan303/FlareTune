import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuickSongPatch, songAssignmentDraft } from './quickSongEditPatch.js';

test('editing an identified local singer keeps unlinked guests in order, even when they share a name', () => {
  const guest = { id: null, name: 'Guest', source: 'local' };
  const song = { id: 'trk_loc_1', source: 'local', creditedArtists: [{ id: 'art_loc_one' }, guest, guest] };
  const draft = songAssignmentDraft(song);
  const [first, a, b] = draft.creditedArtists;
  const patch = creditedArtists => createQuickSongPatch(song, { ...draft, creditedArtists });
  assert.deepEqual(patch([first, a, b]), {});
  assert.deepEqual(patch([first, b, a]), {
    artistCredits: [{ id: first.id }, { keepIndex: 2 }, { keepIndex: 1 }],
  });
  assert.deepEqual(patch([a, { id: 'art_loc_two' }]), {
    artistCredits: [{ keepIndex: 1 }, { id: 'art_loc_two' }],
  });
  assert.deepEqual(patch([first]), { artistIds: [first.id] });
  assert.deepEqual(guest, { id: null, name: 'Guest', source: 'local' });
});

test('quick song edit sends only changed metadata and optional cover', () => {
  const song = { id: 'track-1', title: 'Old', artist: 'Artist', album: 'Album', language: 'zh', audio_url: 'audio-original', cover_url: 'cover-original' };
  assert.deepEqual(createQuickSongPatch(song, { title: ' New ', artist: 'Artist', album: '', language: 'zh' }), {
    title: 'New', album: null,
  });
  assert.deepEqual(createQuickSongPatch(song, { title: 'Old', artist: 'Artist', album: 'Album', language: 'zh' }, 'cover-new'), {
    cover_url: 'cover-new',
  });
});

test('the raw ordered credits survive a rename, reassignment, undo and a cover-only edit', () => {
  const local = { id: 'art_loc_1', name: '周杰倫' };
  const second = { id: 'art_loc_2', name: '合唱者' };
  const other = { id: 'art_loc_3', name: '周杰伦' };
  const song = {
    id: 'song', title: '七里香', artist: 'Jay Chou / 合唱者', album: '七里香', albumId: 'album-1',
    creditedArtists: [local, second], artists: [{ id: 'art_youtube_UCJay', name: 'Jay Chou' }, second],
    duration: 123, cover_url: '/media/covers/existing.jpg',
  };
  const draft = { ...songAssignmentDraft(song), title: '七里香', duration: '123', cover_url: song.cover_url };
  const patch = value => createQuickSongPatch(song, { ...draft, ...value });
  assert.deepEqual(patch({}), {});
  assert.deepEqual(patch({ title: '新歌名' }), { title: '新歌名' });
  assert.deepEqual(patch({ creditedArtists: [other, second] }), { artistIds: [other.id, second.id] });
  assert.deepEqual(patch({ creditedArtists: [second, local] }), { artistIds: [second.id, local.id] });
  assert.deepEqual(patch({ creditedArtists: [], release: null }), { artistIds: [], albumId: null });
  assert.deepEqual(patch({ release: { id: 'album-2', title: '七里香' } }), { albumId: 'album-2' });
  assert.deepEqual(patch({ cover_url: '' }), { cover_url: null });
});

test('external tracks keep artist and album read-only and only emit safe fields (title, language, cover)', () => {
  const sourceArtist = { id: 'art_youtube_A', source: 'youtube', name: 'Singer' };
  const song = { id: 'trk_youtube_1', source: 'youtube', title: 'Song', artist: 'Alias',
    albumId: 'alb_youtube_B', albumSource: 'youtube', album: 'Release', language: 'zh',
    creditedArtists: [sourceArtist], duration: 212, cover_url: 'https://example.org/original.jpg' };
  const draft = { ...songAssignmentDraft(song), title: song.title, language: song.language };
  assert.equal(draft.release.source, 'youtube');
  assert.deepEqual(createQuickSongPatch(song, { ...draft, duration: 215, audio_url: 'audio/other.mp3' }), {});
  assert.deepEqual(createQuickSongPatch(song, { ...draft, title: ' New ' }), { title: 'New' });
  assert.deepEqual(createQuickSongPatch(song, { ...draft, cover_url: null }), { cover_url: null });
  // Attempted artist/album changes on external tracks are stripped from the patch
  assert.deepEqual(createQuickSongPatch(song, { ...draft, artist: 'Other', album: 'Other',
    creditedArtists: [{ id: 'art_loc_1' }, sourceArtist], release: { id: 'alb_loc_1' }, language: 'ja' }), {
    language: 'ja',
  });
  assert.equal(songAssignmentDraft({ ...song, albumId: 'alb_loc_1', albumSource: 'local' }).release.source, 'local');
});

test('cataloged external tracks can reassign artists and albums through the shared edit patch', () => {
  const sourceArtist = { id: 'art_youtube_A', source: 'youtube', name: 'Singer' };
  const song = { id: 'trk_youtube_1', source: 'youtube', cataloged: true, title: 'Song', artist: 'Alias',
    albumId: 'alb_youtube_B', albumSource: 'youtube', album: 'Release', language: 'zh',
    creditedArtists: [sourceArtist], duration: 212, cover_url: 'https://example.org/original.jpg' };
  const draft = songAssignmentDraft(song);
  assert.deepEqual(createQuickSongPatch(song, { ...draft, title: ' New ', creditedArtists: [{ id: 'art_loc_1', name: 'Local' }],
    release: { id: 'alb_loc_1', title: 'Local', source: 'local' }, language: 'ja' }), {
    title: 'New', artistIds: ['art_loc_1'], albumId: 'alb_loc_1', language: 'ja',
  });
  assert.deepEqual(createQuickSongPatch(song, { ...draft, release: null }), { albumId: null });
});
