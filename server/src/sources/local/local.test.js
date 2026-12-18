import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { BASELINE_STATEMENTS } from '../../instance/baseline.generated.js';
import { LocalSourceProvider } from './index.js';
import { SourceRegistry } from '../registry.js';

class InstrumentedStatement {
  constructor(sqlite, counter, sql, params = []) {
    this.sqlite = sqlite;
    this.counter = counter;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    return new InstrumentedStatement(this.sqlite, this.counter, this.sql, params);
  }
  async first() {
    this.counter.reads += 1;
    this.counter.queries.push(this.sql);
    return this.sqlite.prepare(this.sql).get(...this.params) ?? null;
  }
  async all() {
    this.counter.reads += 1;
    this.counter.queries.push(this.sql);
    return { results: this.sqlite.prepare(this.sql).all(...this.params) };
  }
  async run() {
    this.counter.writes += 1;
    this.counter.queries.push(this.sql);
    const statement = this.sqlite.prepare(this.sql);
    if (/\bRETURNING\b/u.test(this.sql)) return { results: statement.all(...this.params) };
    const info = statement.run(...this.params);
    return { meta: { changes: Number(info.changes ?? 0) } };
  }
}

function createInstrumentedD1(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  const counter = { reads: 0, writes: 0, queries: [] };
  const db = {
    sqlite,
    counter,
    resetCounter() {
      counter.reads = 0;
      counter.writes = 0;
      counter.queries.length = 0;
    },
    prepare(sql) {
      return new InstrumentedStatement(sqlite, counter, sql);
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const stmt of statements) {
          results.push(await (/^\s*(?:SELECT|WITH)\b/iu.test(stmt.sql) ? stmt.all() : stmt.run()));
        }
        sqlite.exec('COMMIT');
        return results;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };
  return db;
}

function createR2Mock() {
  const objects = new Map();
  return {
    putObject(key, bytes, { contentType = 'audio/mpeg', etag = '"abc123"' } = {}) {
      const buf = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(String(bytes));
      objects.set(key, { bytes: buf, contentType, httpEtag: etag });
    },
    async head(key) {
      const obj = objects.get(key);
      if (!obj) return null;
      return {
        key,
        size: obj.bytes.byteLength,
        httpEtag: obj.httpEtag,
        httpMetadata: { contentType: obj.contentType },
        writeHttpMetadata(headers) {
          headers.set('Content-Type', obj.contentType);
        },
      };
    },
    async get(key, options = {}) {
      const obj = objects.get(key);
      if (!obj) return null;
      const total = obj.bytes.byteLength;
      const ifMatch = options.onlyIf?.get?.('If-Match');
      if (ifMatch && ifMatch.trim() !== '*' && !ifMatch.split(',').some((tag) => tag.trim() === obj.httpEtag)) {
        return { key, size: total, httpEtag: obj.httpEtag, body: undefined };
      }

      let slice = obj.bytes;
      let range;
      const rangeHeader = options.range?.get?.('Range');
      if (rangeHeader) {
        const m = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
        if (m) {
          const start = m[1] ? Number.parseInt(m[1], 10) : Math.max(0, total - Number.parseInt(m[2], 10));
          const end = m[1] && m[2] ? Math.min(total - 1, Number.parseInt(m[2], 10)) : total - 1;
          if (start >= 0 && start < total && end >= start) {
            slice = obj.bytes.subarray(start, end + 1);
            range = { offset: start, length: slice.byteLength };
          }
        }
      }

      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(slice);
          controller.close();
        },
      });
      return {
        key,
        size: total,
        httpEtag: obj.httpEtag,
        httpMetadata: { contentType: obj.contentType },
        range,
        body,
        writeHttpMetadata(headers) {
          headers.set('Content-Type', obj.contentType);
        },
      };
    },
  };
}

test('createTrackIdempotent supports clientRequestId retry, shared artists/albums, update and reference-safe delete', async (t) => {
  const db = createInstrumentedD1(t);
  const local = new LocalSourceProvider();
  const bucket = createR2Mock();
  bucket.putObject('media/audio/0123456789abcdef.mp3', 'abcdefgh', { etag: '"original-r2-tag"' });
  bucket.putObject('media/audio/replacement.mp3', 'new data', { etag: '"replacement-r2-tag"' });
  const ctx = { db, bucket, accountId: 'admin_1' };

  const first = await local.createTrackIdempotent(ctx, {
    clientRequestId: 'req-upload-001',
    title: '夜に駆ける',
    artist: 'YOASOBI',
    album: 'THE BOOK',
    trackNumber: 1,
    duration: 261.5,
    language: 'ja',
    recordingVersion: 'untrusted-version',
    mediaRef: 'audio/0123456789abcdef.mp3',
    coverRef: 'cover/0123456789abcdef.jpg',
  });
  assert.equal(first.created, true);
  assert.equal(first.idempotentReplay, false);
  assert.match(first.track.id, /^trk_loc_/);
  assert.match(first.track.artistId, /^art_loc_/);
  assert.match(first.track.albumId, /^alb_loc_/);
  assert.equal(first.track.mediaUrl, `/media/tracks/${first.track.id}`);
  assert.equal(first.track.coverUrl, '/media/covers/0123456789abcdef.jpg');
  assert.equal(first.track.recordingVersion, '"original-r2-tag"');
  assert.equal(first.track.fileSize, 8);
  const ranged = await local.streamMedia(ctx, await local.getTrackRow(ctx, first.track.id),
    new Request(`https://example.test${first.track.mediaUrl}`, {
      headers: { Range: 'bytes=2-4', 'If-Match': first.track.recordingVersion },
    }));
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('ETag'), first.track.recordingVersion);
  assert.equal(await ranged.text(), 'cde');
  const replacement = await local.updateTrack(ctx, first.track.id, { mediaRef: 'audio/replacement.mp3' });
  assert.equal(replacement.recordingVersion, '"replacement-r2-tag"');

  // Idempotent retry returns the exact same track without inserting a duplicate
  const replay = await local.createTrackIdempotent(ctx, {
    clientRequestId: 'req-upload-001',
    title: '夜に駆ける',
    artist: 'YOASOBI',
    album: 'THE BOOK',
    trackNumber: 1,
    duration: 261.5,
    language: 'ja',
    mediaRef: 'audio/0123456789abcdef.mp3',
    coverRef: 'cover/0123456789abcdef.jpg',
  });
  assert.equal(replay.created, false);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.track.id, first.track.id);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM tracks').get().n, 1);
  await assert.rejects(() => local.createTrackIdempotent(ctx, {
    clientRequestId: 'req-upload-001', title: 'Different song', mediaRef: 'audio/replacement.mp3',
  }), { code: 'CONFLICT' });
  const anotherAdmin = await local.createTrackIdempotent({ ...ctx, accountId: 'admin_2' }, {
    clientRequestId: 'req-upload-001', title: 'Independent upload', mediaRef: 'audio/replacement.mp3',
  });
  assert.notEqual(anotherAdmin.track.id, first.track.id);

  // Second track by same artist/album shares artistId and albumId
  const second = await local.createTrackIdempotent(ctx, {
    clientRequestId: 'req-upload-002',
    title: '群青',
    artist: 'YOASOBI',
    album: 'THE BOOK',
    trackNumber: 2,
  });
  assert.equal(second.track.artistId, first.track.artistId);
  assert.equal(second.track.albumId, first.track.albumId);

  // getArtist & getAlbum return nested tracks
  const artistDetail = await local.getArtist(ctx, first.track.artistId);
  assert.equal(artistDetail.tracks.length, 2);
  assert.equal(artistDetail.albums.length, 1);

  const albumDetail = await local.getAlbum(ctx, first.track.albumId);
  assert.deepEqual(albumDetail.tracks.map((tr) => tr.trackNumber), [1, 2]);

  // updateTrack synchronizes FTS5
  const updated = await local.updateTrack(ctx, second.track.id, { title: 'ハルジオン' });
  assert.equal(updated.title, 'ハルジオン');
  assert.equal((await local.search(ctx, { query: '群青', type: 'tracks' })).tracks.length, 0);
  assert.equal((await local.search(ctx, { query: 'ハルジオン', type: 'tracks' })).tracks.length, 1);

  // An unreferenced track deletes cleanly
  const hardDel = await local.deleteTrack(ctx, second.track.id);
  assert.deepEqual(hardDel, { deleted: true, id: second.track.id });
  assert.equal(await local.getTrack(ctx, second.track.id), null);

  // A playlist (including favorites) reference rejects deletion without changing the recording
  const now = new Date().toISOString();
  db.sqlite.prepare(`
    INSERT INTO accounts (account_id, username, display_name, role, status, created_at, updated_at)
    VALUES ('u1', 'u1', 'U1', 'member', 'active', ?, ?)
  `).run(now, now);
  db.sqlite.prepare(`
    INSERT INTO member_playlists (id, account_id, kind, name, created_at, updated_at)
    VALUES ('pl_u1', 'u1', 'favorite', 'Fav', ?, ?)
  `).run(now, now);
  db.sqlite.prepare(`
    INSERT INTO member_playlist_items (playlist_id, track_id, sort_order, added_at)
    VALUES ('pl_u1', ?, 1, ?)
  `).run(first.track.id, now);

  const before = db.sqlite.prepare('SELECT * FROM tracks WHERE id = ?').get(first.track.id);
  await assert.rejects(() => local.deleteTrack(ctx, first.track.id), { code: 'TRACK_IN_USE', status: 409 });
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM tracks WHERE id = ?').get(first.track.id), before);
  assert.equal(before.availability, 'available');
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM member_playlist_items WHERE track_id = ?')
    .get(first.track.id).n, 1);
  assert.ok(await bucket.head('media/audio/0123456789abcdef.mp3'), 'media stays in storage');
  assert.equal((await local.getTrack(ctx, first.track.id)).availability.status, 'available');
  assert.equal((await local.search(ctx, { query: '夜に駆ける', type: 'tracks' })).tracks.length, 1);
});

test('artist and album searches page over all indexed matches including CJK and romaji', async (t) => {
  const db = createInstrumentedD1(t);
  const local = new LocalSourceProvider();
  for (const suffix of ['A', 'B', 'C', 'D']) {
    await local.createTrackIdempotent({ db }, {
      title: `Track ${suffix}`,
      artist: `星空 ${suffix}`,
      album: `サクラ ${suffix}`,
    });
  }
  for (const [type, query, prefix, field] of [
    ['artists', '星', '星空', 'name'],
    ['albums', 'sakura', 'サクラ', 'title'],
  ]) {
    let cursor = null;
    for (const suffix of ['A', 'B', 'C', 'D']) {
      const page = await local.search({ db }, { type, query, limit: 1, cursor });
      assert.deepEqual(page[type].map(item => item[field]), [`${prefix} ${suffix}`]);
      cursor = page.nextCursor;
      assert.equal(Boolean(cursor), suffix !== 'D');
    }
  }
});

test('artist lists and search offer a representative cover from that artist’s available tracks', async t => {
  const db = createInstrumentedD1(t);
  const local = new LocalSourceProvider();
  const ctx = { db };
  const coverRef = 'cover/0123456789abcdef.jpg';
  await local.createTrackIdempotent(ctx, { title: 'Cover source', artist: 'Photo Artist', album: 'Picture', coverRef });
  await local.createTrackIdempotent(ctx, { title: 'No cover', artist: 'Another Artist', album: 'Blank' });
  db.sqlite.prepare("UPDATE tracks SET cover_ref = '/placeholder-album.svg' WHERE title = 'Cover source'").run();
  const listed = (await local.listArtists(ctx)).artists;
  const searched = (await local.search(ctx, { query: 'Photo Artist', type: 'artists' })).artists;
  assert.equal(listed.find(artist => artist.name === 'Photo Artist').thumbnailUrl, '/media/covers/0123456789abcdef.jpg');
  assert.equal(listed.find(artist => artist.name === 'Another Artist').thumbnailUrl, undefined);
  assert.equal(searched[0]?.thumbnailUrl, '/media/covers/0123456789abcdef.jpg');
});

test('language browse selects and paginates available songs, artists, and albums by track language', async t => {
  const db = createInstrumentedD1(t);
  const local = new LocalSourceProvider();
  const ctx = { db };
  const addTrack = (title, artist, album, language) => local.createTrackIdempotent(ctx, { title, artist, album, language });
  await addTrack('English only', 'Abe', 'Abe Album', 'en');
  await addTrack('中文原声', 'Mika', 'Mixed Album', 'zh');
  await addTrack('English in mixed album', 'Mika', 'Mixed Album', 'en');
  await addTrack('第二首', 'Mika', 'Mixed Album', 'zh');
  await addTrack('第三首', 'Zeta', 'Zeta Album', 'zh');
  await addTrack('粵語原聲', 'Mika', 'Mixed Album', 'yue');
  await addTrack('French song', 'Yuki', 'French Album', 'fr');
  await addTrack('Untagged song', 'Unknown', 'Untagged Album', null);
  const hidden = await addTrack('Deleted Chinese song', 'Hidden Artist', 'Hidden Album', 'zh');
  db.sqlite.prepare("UPDATE tracks SET availability = 'deleted' WHERE id = ?").run(hidden.track.id);

  const zhArtists = await local.listArtists(ctx, { language: 'zh', limit: 1 });
  assert.deepEqual(zhArtists.artists.map(artist => artist.name), ['Mika']);
  assert.equal(zhArtists.total, undefined);
  assert.ok(zhArtists.nextCursor);
  const zhArtistsNext = await local.listArtists(ctx, { language: 'zh', limit: 1, cursor: zhArtists.nextCursor });
  assert.deepEqual(zhArtistsNext.artists.map(artist => artist.name), ['Zeta']);
  assert.equal(zhArtistsNext.total, undefined);
  assert.equal(zhArtistsNext.nextCursor, null);

  const zhAlbums = await local.listAlbums(ctx, { language: 'zh', limit: 1 });
  assert.deepEqual(zhAlbums.albums.map(album => album.title), ['Mixed Album']);
  assert.equal(zhAlbums.total, undefined);
  assert.ok(zhAlbums.nextCursor);
  const zhAlbumsNext = await local.listAlbums(ctx, { language: 'zh', limit: 1, cursor: zhAlbums.nextCursor });
  assert.deepEqual(zhAlbumsNext.albums.map(album => album.title), ['Zeta Album']);
  assert.equal(zhAlbumsNext.total, undefined);
  assert.equal(zhAlbumsNext.nextCursor, null);
  assert.deepEqual((await local.listAlbums(ctx, { artistId: zhArtists.artists[0].id, language: 'ja' })).albums, []);

  assert.deepEqual((await local.listArtists(ctx, { language: 'other' })).artists.map(artist => artist.name), ['Mika', 'Unknown', 'Yuki']);
  assert.deepEqual((await local.listAlbums(ctx, { language: 'other' })).albums.map(album => album.title), ['French Album', 'Mixed Album', 'Untagged Album']);
  db.resetCounter();
  const otherTracks = await local.listTracks(ctx, { language: 'other', limit: 2 });
  assert.ok(otherTracks.nextCursor);
  assert.equal(otherTracks.total, undefined);
  const otherTracksNext = await local.listTracks(ctx, { language: 'other', limit: 2, cursor: otherTracks.nextCursor });
  assert.deepEqual([...otherTracks.tracks, ...otherTracksNext.tracks].map(track => track.language ?? '').sort(), ['', 'fr', 'yue']);
  assert.equal(otherTracksNext.total, undefined);
  assert.equal(otherTracksNext.nextCursor, null);
  assert.equal(db.counter.reads, 3);
  assert.deepEqual((await local.listArtists(ctx, { language: 'all' })).artists.map(artist => artist.name),
    ['Abe', 'Hidden Artist', 'Mika', 'Unknown', 'Yuki', 'Zeta']);
});

test('recently added pages use actual instance admission time for external tracks', async t => {
  const db = createInstrumentedD1(t);
  const local = new LocalSourceProvider();
  const add = db.sqlite.prepare(`INSERT INTO tracks
    (id, source, source_id, title, created_at, updated_at, cataloged_at, source_verified_at, availability)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const seed = (id, source, created, cataloged = null, verified = null, state = 'available') =>
    add.run(id, source, id, id, created, created, cataloged, verified, state);
  seed('trk_local_a', 'local', '2026-12-03');
  seed('trk_local_b', 'local', '2026-12-03');
  seed('trk_external_a', 'youtube', '2026-11-01', '2026-12-04', '2026-11-01');
  seed('trk_external_pending', 'youtube', '2026-12-05', null, '2026-12-05');
  seed('trk_external_retired', 'youtube', '2026-11-01', '2026-12-06', '2026-11-01', 'deleted');

  const options = { includeExternal: true, sort: 'recently_added', limit: 2 };
  const first = await local.listTracks({ db }, options);
  assert.deepEqual(first.tracks.map(track => track.id), ['trk_external_a', 'trk_local_a']);
  const next = await local.listTracks({ db }, { ...options, cursor: first.nextCursor });
  assert.deepEqual(next.tracks.map(track => track.id), ['trk_local_b']);
  assert.equal(next.nextCursor, null);
  assert.equal((await local.listTracks({ db }, { includeTotal: true })).total, 2);
});

test('streamMedia serves R2 GET/HEAD 200/206 Range and strong ETag If-Match with ZERO D1 queries', async (t) => {
  const db = createInstrumentedD1(t);
  const bucket = createR2Mock();
  const payload = new TextEncoder().encode('0123456789ABCDEFGHIJKLMNOP'); // 26 bytes
  bucket.putObject('media/audio/0123456789abcdef.mp3', payload, {
    contentType: 'audio/mpeg',
    etag: '"strong-etag-1"',
  });

  const local = new LocalSourceProvider();
  const trackRow = {
    id: 'trk_loc_stream',
    media_ref: 'audio/0123456789abcdef.mp3',
    mime_type: 'audio/mpeg',
  };
  const ctx = { db, env: { MEDIA_BUCKET: bucket } };
  db.resetCounter();

  // 1. HEAD 200
  const headRes = await local.streamMedia(ctx, trackRow, new Request('https://tune.example/media/tracks/trk_loc_stream', {
    method: 'HEAD',
  }));
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('Content-Length'), '26');
  assert.equal(headRes.headers.get('ETag'), '"strong-etag-1"');
  assert.equal(headRes.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(await headRes.text(), '');

  // 2. GET 200 full
  const fullRes = await local.streamMedia(ctx, trackRow, new Request('https://tune.example/media/tracks/trk_loc_stream'));
  assert.equal(fullRes.status, 200);
  assert.equal(fullRes.headers.get('Content-Length'), '26');
  assert.equal(await fullRes.text(), '0123456789ABCDEFGHIJKLMNOP');

  // 3. GET 206 partial Range
  const rangeRes = await local.streamMedia(ctx, trackRow, new Request('https://tune.example/media/tracks/trk_loc_stream', {
    headers: { Range: 'bytes=10-17' },
  }));
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('Content-Range'), 'bytes 10-17/26');
  assert.equal(rangeRes.headers.get('Content-Length'), '8');
  assert.equal(await rangeRes.text(), 'ABCDEFGH');

  // 4. GET 206 with matching strong If-Match
  const matchRes = await local.streamMedia(ctx, trackRow, new Request('https://tune.example/media/tracks/trk_loc_stream', {
    headers: { Range: 'bytes=0-3', 'If-Match': '"strong-etag-1"' },
  }));
  assert.equal(matchRes.status, 206);
  assert.equal(await matchRes.text(), '0123');

  // 5. If-Match mismatch and weak ETag rejected with 412
  const mismatchRes = await local.streamMedia(ctx, trackRow, new Request('https://tune.example/media/tracks/trk_loc_stream', {
    headers: { 'If-Match': '"wrong-etag"' },
  }));
  assert.equal(mismatchRes.status, 412);

  const weakRes = await local.streamMedia(ctx, trackRow, new Request('https://tune.example/media/tracks/trk_loc_stream', {
    headers: { 'If-Match': 'W/"strong-etag-1"' },
  }));
  assert.equal(weakRes.status, 412);

  // 6. Out-of-bounds Range returns 416
  const oobRes = await local.streamMedia(ctx, trackRow, new Request('https://tune.example/media/tracks/trk_loc_stream', {
    headers: { Range: 'bytes=99-120' },
  }));
  assert.equal(oobRes.status, 416);
  assert.equal(oobRes.headers.get('Content-Range'), 'bytes */26');

  // Assert ZERO D1 reads or writes across all streaming calls
  assert.equal(db.counter.reads, 0);
  assert.equal(db.counter.writes, 0);
});

test('sampleRandom uses the instance catalog and skips unadmitted, unverified and unavailable tracks', async (t) => {
  const db = createInstrumentedD1(t);
  const local = new LocalSourceProvider();
  const registry = new SourceRegistry();
  const now = new Date().toISOString();

  await local.createTrackIdempotent({ db }, { id: 'trk_loc_1', title: 'Local 1', artist: 'A1' });
  await local.createTrackIdempotent({ db }, { id: 'trk_loc_2', title: 'Local 2', artist: 'A2' });

  const add = db.sqlite.prepare(`INSERT INTO tracks
    (id, source, source_id, title, created_at, updated_at, cataloged_at, source_verified_at)
    VALUES ('trk_youtube_' || ?, 'youtube', ?, ?, ?, ?, ?, ?)`);
  const admitted = 'aBcDefGhijk';
  const anotherAdmitted = 'ZBcDefGhijk';
  const lyricsOnly = 'NBcDefGhijk';
  const unverified = '4BcDefGhijk';
  add.run(admitted, admitted, 'First YT', now, now, now, now);
  add.run(anotherAdmitted, anotherAdmitted, 'Second YT', now, now, now, now);
  add.run(lyricsOnly, lyricsOnly, 'Only lyrics', now, now, null, now);
  add.run(unverified, unverified, 'Imported snapshot', now, now, now, null);

  // Disabled sources are skipped, even after catalog admission.
  db.resetCounter();
  const whileDisabled = await local.sampleRandom({ db }, {
    limit: 10,
    excludeIds: ['trk_loc_1'],
    externalSources: ['youtube'],
  });
  assert.deepEqual(whileDisabled.map((tr) => tr.id), ['trk_loc_2']);
  assert.ok(db.counter.queries.every((q) => !/ORDER\s+BY\s+RANDOM\s*\(\s*\)/i.test(q)));

  // A ready source contributes all admitted, verified instance tracks.
  await registry.setExtensionState(db, 'youtube', { enabled: true, status: 'ready' });
  const whileEnabled = await local.sampleRandom({ db }, {
    limit: 10,
    excludeIds: ['trk_loc_1'],
    externalSources: ['youtube'],
  });
  assert.deepEqual(whileEnabled.map((tr) => tr.id).sort(), ['trk_loc_2', `trk_youtube_${admitted}`, `trk_youtube_${anotherAdmitted}`].sort());

  // auth_expired -> skipped again
  await registry.setExtensionState(db, 'youtube', { enabled: true, status: 'auth_expired' });
  const whileExpired = await local.sampleRandom({ db }, {
    limit: 10,
    excludeIds: ['trk_loc_1'],
    externalSources: ['youtube'],
  });
  assert.deepEqual(whileExpired.map((tr) => tr.id), ['trk_loc_2']);
});

test('5,000-track FTS5 benchmark: EXPLAIN QUERY PLAN & timing for hit, miss (zzzznotfound), and romaji queries', async (t) => {
  const db = createInstrumentedD1(t);
  const local = new LocalSourceProvider();
  const { buildTrackSearchFields } = await import('../normalize.js');

  const now = new Date().toISOString();
  const insertStmt = db.sqlite.prepare(`
    INSERT INTO tracks (
      id, media_type, source, source_id, recording_version,
      title, artist_display, album_display,
      duration_sec, language, availability,
      title_norm, artist_norm, album_norm, romanized_norm, search_grams,
      created_at, updated_at
    ) VALUES (
      ?, 'audio', 'local', ?, '',
      ?, ?, ?,
      210, ?, 'available',
      ?, ?, ?, ?, ?,
      ?, ?
    )
  `);

  db.sqlite.exec('BEGIN');
  for (let i = 0; i < 5000; i += 1) {
    let title;
    let artist;
    let album;
    let lang;
    if (i === 1234) {
      title = '夜空の流星群';
      artist = '星野テスト';
      album = '銀河コレクション';
      lang = 'ja';
    } else if (i === 2345) {
      title = 'こころの風';
      artist = 'サクラバンド';
      album = '春の日記';
      lang = 'ja';
    } else if (i === 3456) {
      title = '夜に駆ける';
      artist = 'YOASOBI';
      album = 'THE BOOK';
      lang = 'ja';
    } else if (i % 3 === 0) {
      title = `晴天旋律 第${i}章`;
      artist = `华语歌手 ${i % 97}`;
      album = `专辑 ${i % 43}`;
      lang = 'zh';
    } else if (i % 3 === 1) {
      title = `カタカナソング ${i}`;
      artist = `テストアーティスト ${i % 89}`;
      album = `ベスト ${i % 37}`;
      lang = 'ja';
    } else {
      title = `Synthwave Horizon ${i}`;
      artist = `Digital Artist ${i % 101}`;
      album = `Neon Nights ${i % 29}`;
      lang = 'en';
    }

    const fts = buildTrackSearchFields({ title, artist, album });
    const id = `trk_loc_${String(i).padStart(5, '0')}`;
    insertStmt.run(
      id,
      id,
      title,
      artist,
      album,
      lang,
      fts.title_norm,
      fts.artist_norm,
      fts.album_norm,
      fts.romanized_norm,
      fts.search_grams,
      now,
      now,
    );
  }
  db.sqlite.exec('COMMIT');

  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM tracks').get().n, 5000);

  const inspectPlan = (ftsQuery) => db.sqlite.prepare(`
    EXPLAIN QUERY PLAN
    SELECT t.*, bm25(tracks_fts, 10.0, 6.0, 4.0, 5.0, 1.0) AS fts_rank
    FROM tracks_fts
    CROSS JOIN tracks t ON t.rowid = tracks_fts.rowid
    WHERE tracks_fts MATCH ?
      AND t.source = 'local'
      AND t.availability = 'available'
    ORDER BY fts_rank ASC, t.id ASC
    LIMIT 20 OFFSET 0
  `).all(ftsQuery).map((row) => row.detail);

  const { buildFtsMatchQuery } = await import('../normalize.js');

  const scenarios = [
    { name: 'CJK substring hit ("流星")', query: '流星', expectIds: ['trk_loc_01234'] },
    { name: 'CJK 1-char hit ("星")', query: '星', expectMin: 1 },
    { name: 'Zero-hit query ("zzzznotfound")', query: 'zzzznotfound', expectCount: 0 },
    { name: 'Japanese romaji hit ("kokoro")', query: 'kokoro', expectIds: ['trk_loc_02345'] },
    { name: 'Japanese katakana romaji hit ("sakura")', query: 'sakura', expectIds: ['trk_loc_02345'] },
  ];

  const report = [];
  for (const sc of scenarios) {
    const ftsQuery = buildFtsMatchQuery(sc.query);
    const planDetails = inspectPlan(ftsQuery);
    assert.ok(
      planDetails.some((d) => /SCAN tracks_fts VIRTUAL TABLE INDEX/i.test(d)),
      `Expected FTS5 virtual table index scan for ${sc.name}, got: ${JSON.stringify(planDetails)}`,
    );
    assert.ok(
      planDetails.some((d) => /SEARCH t USING INTEGER PRIMARY KEY \(rowid=\?\)/i.test(d)),
      `Expected PK rowid lookup on tracks for ${sc.name}, got: ${JSON.stringify(planDetails)}`,
    );
    assert.ok(
      planDetails.every((d) => !/\bSCAN (tracks|t)\b/i.test(d)),
      `Forbidden full-table scan in ${sc.name}: ${JSON.stringify(planDetails)}`,
    );

    db.resetCounter();
    const t0 = performance.now();
    const res = await local.search({ db }, { query: sc.query, type: 'tracks', limit: 20 });
    const durationMs = Number((performance.now() - t0).toFixed(3));

    assert.equal(db.counter.reads, 1, `Expected 1 DB read query for ${sc.name}`);
    assert.equal(db.counter.writes, 0);

    if (sc.expectIds) {
      assert.deepEqual(res.tracks.map((tr) => tr.id), sc.expectIds, `Unexpected hits for ${sc.name}`);
    }
    if (sc.expectCount !== undefined) {
      assert.equal(res.tracks.length, sc.expectCount, `Unexpected count for ${sc.name}`);
    }
    if (sc.expectMin !== undefined) {
      assert.ok(res.tracks.length >= sc.expectMin, `Expected >= ${sc.expectMin} hits for ${sc.name}`);
    }
    assert.ok(durationMs < 50, `Expected < 50ms for ${sc.name}, got ${durationMs}ms`);

    report.push({
      scenario: sc.name,
      ftsQuery,
      hits: res.tracks.length,
      durationMs,
      dbReads: db.counter.reads,
      plan: planDetails,
    });
  }

  t.diagnostic(`5,000-track FTS5 benchmark:\n${JSON.stringify(report, null, 2)}`);
});
