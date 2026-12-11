import test from 'node:test';
import assert from 'node:assert/strict';

import {
  backfillCatalogLoudness,
  parseCliArgs,
} from './backfill-loudness.mjs';

test('parseCliArgs parses flags, env defaults, and validates bounds', () => {
  const opts = parseCliArgs(
    ['--dry-run', '--force', '--batch-size', '25', '--limit', '10'],
    { FLARETUNE_URL: 'https://music.example.com/', FLARETUNE_USERNAME: 'admin', FLARETUNE_PASSWORD: 'secret' },
  );
  assert.equal(opts.url, 'https://music.example.com/');
  assert.equal(opts.username, 'admin');
  assert.equal(opts.password, 'secret');
  assert.equal(opts.dryRun, true);
  assert.equal(opts.force, true);
  assert.equal(opts.batchSize, 25);
  assert.equal(opts.limit, 10);

  assert.throws(() => parseCliArgs(['--batch-size', '0']), /between 1 and 100/);
  assert.throws(() => parseCliArgs(['--limit', '-1']), /positive integer/);
  assert.throws(() => parseCliArgs(['--bogus']), /Unknown option/);
});

test('backfillCatalogLoudness supports dry-run without writing back', async () => {
  const writes = [];
  const client = {
    async listLocalTracks({ cursor }) {
      if (cursor) return { tracks: [], nextCursor: null };
      return {
        tracks: [
          { id: 'trk_loc_1', title: 'Song 1', mediaType: 'audio', availability: { status: 'available' }, recordingVersion: '"v1"', trackGainDb: null, trackPeak: null },
          { id: 'trk_loc_2', title: 'Video 1', mediaType: 'video', availability: { status: 'available' }, recordingVersion: '"v2"', trackGainDb: null, trackPeak: null },
        ],
        nextCursor: null,
      };
    },
    async updateTrackLoudness(id, body) {
      writes.push([id, body]);
    },
  };

  const summary = await backfillCatalogLoudness(client, {
    dryRun: true,
    log: () => {},
    measureTrack: async () => ({ trackGainDb: -6.12345, trackPeak: 0.9312345 }),
  });

  assert.deepEqual(summary, { scanned: 2, measured: 1, updated: 0, dryRun: 1, skipped: 1, failed: 0 });
  assert.equal(writes.length, 0);
});

test('backfillCatalogLoudness paginates, writes back loudness, handles 409 conflicts and respects limit', async () => {
  const writes = [];
  const pages = [
    {
      tracks: [
        { id: 'trk_loc_1', title: 'A', mediaType: 'audio', availability: { status: 'available' }, recordingVersion: '"v1"', trackGainDb: null, trackPeak: null },
        { id: 'trk_loc_2', title: 'B', mediaType: 'audio', availability: { status: 'available' }, recordingVersion: '"v2"', trackGainDb: null, trackPeak: null },
      ],
      nextCursor: 'page2',
    },
    {
      tracks: [
        { id: 'trk_loc_3', title: 'C', mediaType: 'audio', availability: { status: 'available' }, recordingVersion: '"v3"', trackGainDb: null, trackPeak: null },
        { id: 'trk_loc_4', title: 'D', mediaType: 'audio', availability: { status: 'available' }, recordingVersion: '"v4"', trackGainDb: null, trackPeak: null },
      ],
      nextCursor: null,
    },
  ];
  const client = {
    async listLocalTracks({ cursor }) {
      return cursor === 'page2' ? pages[1] : pages[0];
    },
    async updateTrackLoudness(id, body) {
      if (id === 'trk_loc_2') {
        const err = new Error('Version changed');
        err.status = 409;
        throw err;
      }
      writes.push({ id, ...body });
    },
  };

  const summary = await backfillCatalogLoudness(client, {
    batchSize: 2,
    limit: 3,
    log: () => {},
    measureTrack: async (_client, track) => ({
      trackGainDb: track.id === 'trk_loc_1' ? -5.25 : -3.5,
      trackPeak: 0.91,
    }),
  });

  assert.deepEqual(summary, { scanned: 3, measured: 3, updated: 2, dryRun: 0, skipped: 1, failed: 0 });
  assert.deepEqual(writes, [
    { id: 'trk_loc_1', trackGainDb: -5.25, trackPeak: 0.91, expectedRecordingVersion: '"v1"' },
    { id: 'trk_loc_3', trackGainDb: -3.5, trackPeak: 0.91, expectedRecordingVersion: '"v3"' },
  ]);
});
