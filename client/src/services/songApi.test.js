import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchSongById, SongFetchError } from './songApi.js';

test('fetchSongById uses the current path endpoint and returns its object payload', async () => {
  const requests = [];
  const track = { id: 'song / one', title: 'Current contract', mediaUrl: '/media/tracks/song-one',
    coverUrl: '/media/covers/one.jpg', availability: { status: 'available' } };
  const song = await fetchSongById('song / one', {
    apiBase: 'https://music-api.example/',
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return new Response(JSON.stringify({
        ok: true,
        data: track,
      }));
    },
  });

  assert.deepEqual(requests, [{
    url: 'https://music-api.example/api/tracks/song%20%2F%20one',
    init: { credentials: 'include', cache: 'no-store' },
  }]);
  assert.deepEqual(song, { ...track, audio_url: track.mediaUrl, cover_url: track.coverUrl });
});

test('fetchSongById rejects the retired array response shape', async () => {
  const song = await fetchSongById('legacy', {
    apiBase: 'https://music-api.example',
    fetchImpl: async () => new Response(JSON.stringify({
      code: 200,
      data: [{ id: 'legacy' }],
    })),
  });

  assert.equal(song, null);
});

test('fetchSongById exposes HTTP status without accepting an error payload', async () => {
  await assert.rejects(
    fetchSongById('missing', {
      apiBase: 'https://music-api.example',
      fetchImpl: async () => new Response('{}', { status: 404 }),
    }),
    (error) => error instanceof SongFetchError && error.status === 404,
  );
});
