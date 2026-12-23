import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogSongBody } from './catalogSongDraft.js';

const draft = {
  id: 'song_123', title: ' Song ', artist: ' Artist ', album: '', duration: 203,
  language: 'en', audio_url: '/media/audio/original.mp3', cover_url: '/media/cover/new.webp',
};

test('editing a catalog song only submits metadata and cover', () => {
  assert.deepEqual(catalogSongBody(draft, false), {
    title: 'Song', artist: 'Artist', album: null, duration: 203,
    language: 'en', cover_url: '/media/cover/new.webp',
  });
});

test('creating a catalog song includes generated identity and uploaded audio', () => {
  assert.deepEqual(catalogSongBody(draft, true), {
    id: 'song_123', title: 'Song', artist: 'Artist', album: null, duration: 203,
    language: 'en', audio_url: '/media/audio/original.mp3', cover_url: '/media/cover/new.webp',
  });
});

test('parsed album artist and year tags travel to the server and blanks stay unsent', () => {
  const tagged = { ...draft, albumArtist: ' 周杰伦 ', year: '2024' };
  assert.deepEqual(catalogSongBody(tagged, true), {
    id: 'song_123', title: 'Song', artist: 'Artist', album: null, duration: 203,
    language: 'en', audio_url: '/media/audio/original.mp3', cover_url: '/media/cover/new.webp',
    albumArtist: '周杰伦', year: 2024,
  });
  const blank = { ...draft, albumArtist: '   ', year: '' };
  const body = catalogSongBody(blank, false);
  assert.equal('albumArtist' in body, false, 'a blank album artist is omitted');
  assert.equal('year' in body, false, 'a blank year is omitted');
  const outOfRange = { ...draft, year: '205' };
  assert.equal('year' in catalogSongBody(outOfRange, true), false);
});
