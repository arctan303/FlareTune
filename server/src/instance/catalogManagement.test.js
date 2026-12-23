import assert from 'node:assert/strict';
import test from 'node:test';
import { freshApi } from '../../../tooling/verify/fresh-api-fixture.mjs';
import { LocalSourceProvider } from '../sources/local/index.js';
import { projectCatalog } from './catalogProjection.js';
import { withAssignedRecordings } from './catalogDetails.js';
import { admitExternalTracks, toSnapshot } from './externalTrackRegistration.js';

const tracks = 'admin/catalog/tracks';
const artists = 'admin/catalog/artists';
const albums = 'admin/catalog/albums';
const id = 'trk_youtube_aBcDefGhijk';
const song = tracks + '/' + id;
const originalArtist = 'art_youtube_UCOne';
const originalAlbum = 'alb_youtube_MPREb_first';
const upstream = { id, source: 'youtube', title: 'Upstream', album: 'First', albumId: originalAlbum,
  artist: 'One / Unknown / Two', artistId: originalArtist, language: 'en', coverUrl: '/media/covers/youtube?ref=one',
  sourceId: 'aBcDefGhijk', mediaType: 'audio', availability: { status: 'available' },
  artists: [{ id: originalArtist, name: 'One' }, { name: 'Unknown' }, { id: 'art_youtube_UCTwo', name: 'Two' }] };
const ids = result => result.tracks.map(t => t.id);
const revision = async member => (await member('account/sync-state')).catalogRevision;

async function fixture(t) {
  const api = await freshApi(t);
  const { db, admin } = api;
  db.sqlite.exec(`INSERT INTO artists (id,source,source_id,name,name_norm,created_at,updated_at)
    VALUES ('art_youtube_UCOne','youtube','UCOne','One','one','2026','2026'),
           ('art_youtube_UCTwo','youtube','UCTwo','Two','two','2026','2026');
    INSERT INTO albums (id,source,source_id,title,title_norm,artist_id,created_at,updated_at)
      VALUES ('alb_youtube_MPREb_first','youtube','MPREb_first','First','first','art_youtube_UCOne','2026','2026');
    INSERT INTO tracks(id,source,source_id,title,created_at,updated_at,source_verified_at)
      VALUES ('trk_youtube_QBcDefGhijk','youtube','QBcDefGhijk','Lyrics only','2026','2026','2026');`);
  const snapshot = toSnapshot(upstream, id, upstream.sourceId, 'verified');
  db.sqlite.prepare(`INSERT INTO tracks (id,source,source_id,title,title_norm,artist_display,
    album_display,language,cover_ref,metadata_json,created_at,updated_at,source_verified_at,cataloged_at,artist_id,album_id)
    VALUES (?,'youtube','aBcDefGhijk','Upstream','upstream',?,'First','en',?,?,
      '2026','2026','2026','2026',?,?)`).run(id, snapshot.artist, snapshot.coverRef, JSON.stringify(snapshot.metadata),
    originalArtist, originalAlbum);
  db.sqlite.prepare(`INSERT INTO track_contributors (track_id, position, artist_id)
    VALUES (?, 1, 'art_youtube_UCTwo')`).run(id);
  const { track } = await new LocalSourceProvider().createTrackIdempotent({ db },
    { title: 'Local track', artist: 'Local singer', album: 'Local record' });
  const partner = await admin(artists, 'POST', { name: 'Duet partner', aliases: ['Partner alias'] }, 201);
  const readmit = async trackIds => {
    db.sqlite.prepare("UPDATE extensions SET enabled = 1, status = 'ready', epoch = 'verified' WHERE id = 'youtube'").run();
    try {
      return await admitExternalTracks({
        db, env: { SETUP_SECRET: 'catalog-management-fixture-secret' }, assertPublicVideo() {},
        youtube: {
          async assertReadyForRegistration() { return { enabled: true, status: 'ready', epoch: 'verified' }; },
          async verifyTrackForRegistration() {},
          async getTrack(_context, trackId) {
            return { ...upstream, id: trackId, sourceId: trackId.slice('trk_youtube_'.length) };
          },
          async getAlbum() { return null; },
        },
      }, trackIds);
    } finally {
      db.sqlite.prepare("UPDATE extensions SET enabled = 0, status = 'disabled', epoch = '0' WHERE id = 'youtube'").run();
    }
  };
  return { ...api, track, partner, readmit };
}

test('an administrator can manage one catalog by recording source or identity source', async t => {
  const { admin, member, limited, track } = await fixture(t);
  await member(tracks + '?source=all', 'GET', undefined, 403);
  await limited(song, 'GET', undefined, 403);
  assert.deepEqual(ids(await admin(tracks)), [track.id]);
  assert.deepEqual(ids(await admin(tracks + '?source=local')), [track.id]);
  assert.deepEqual(ids(await admin(tracks + '?source=youtube')), [id]);
  const page = await admin(tracks + '?source=all&includeTotal=1&limit=1');
  assert.equal(page.total, 2);
  const rest = await admin(tracks + '?source=all&limit=1&cursor=' + encodeURIComponent(page.nextCursor));
  assert.deepEqual(new Set([...ids(page), ...ids(rest)]), new Set([id, track.id]));
  assert.equal(rest.nextCursor, null);
  for (const [path, key] of [[artists, 'artists'], [albums, 'albums']]) {
    const all = (await admin(path + '?source=all'))[key];
    for (const source of ['local', 'youtube']) {
      const some = (await admin(path + '?source=' + source))[key];
      assert.ok(some.length && some.length < all.length);
      assert.deepEqual(some, all.filter(e => e.source === source));
    }
  }
  await admin(tracks + '?source=not_a_source', 'GET', undefined, 400);
  await admin(tracks + '/trk_youtube_QBcDefGhijk', 'GET', undefined, 404);
  const before = await admin(song);
  assert.equal(before.albumSource, 'youtube');
  assert.equal(before.customCover, false);
  const expectedUpdatedAt = before.updatedAt;
  await member(song, 'DELETE', { expectedUpdatedAt, confirmDelete: true }, 403);
  await admin(song, 'DELETE', { expectedUpdatedAt }, 400);
  for (const patch of [{ source: 'local' }, { mediaRef: 'audio/bad' }, { artistIds: [track.artistId, track.artistId] },
    { artistIds: ['art_missing'] }, { albumId: 'alb_missing' }, { coverRef: 'https://example.org/other' }]) {
    await admin(song, 'PUT', { expectedUpdatedAt, ...patch }, 400);
  }
  assert.deepEqual(await admin(song), before);
});

test('shared edits reach old references and live results, withdrawal restores the source and readmission reuses the recording', async t => {
  const { db, member, admin, track, partner, readmit } = await fixture(t);
  const { playlist } = await member('account/playlists', 'POST', { name: 'Private mix', trackIds: [id, track.id] }, 201);
  const mix = 'account/playlists/' + playlist.id;
  const firstInMix = async () => (await member(mix)).playlist.tracks[0];
  const event = { eventId: 'first', trackId: id, playedAt: Date.now() - 3000 };
  const report = e => member('account/play-events', 'POST', { events: [e] });
  await report(event);
  const rev = await revision(member);
  const before = await admin(song);
  const expectedUpdatedAt = before.updatedAt;
  const edited = await admin(song, 'PUT', { expectedUpdatedAt, title: 'New title', language: 'zh',
    artistIds: [track.artistId, partner.id], albumId: track.albumId, coverRef: 'cover/0011223344556677.jpg' });
  assert.equal(edited.source, 'youtube');
  assert.equal(edited.albumSource, 'local');
  assert.equal(edited.customCover, true);
  assert.deepEqual(edited.creditedArtists.map(a => a.source), ['local', 'local']);
  assert.ok(await revision(member) > rev);
  await admin(song, 'PUT', { expectedUpdatedAt, title: 'Outdated' }, 409);
  await admin(song, 'DELETE', { expectedUpdatedAt, confirmDelete: true }, 409);
  await admin(mix, 'GET', undefined, 404);
  for (const view of [edited, await firstInMix(), (await member('account/history')).tracks[0], await member('tracks/' + id),
    (await member('tracks/resolve', 'POST', { trackIds: [id] })).tracks[0], await projectCatalog(db, upstream)]) {
    assert.equal(view.id, id);
    assert.equal(view.cataloged, true);
    assert.equal(view.title, 'New title');
    assert.equal(view.language, 'zh');
    assert.equal(view.artist, 'Local singer / Duet partner');
    assert.equal(view.album, 'Local record');
    assert.equal(view.coverUrl, '/media/covers/0011223344556677.jpg');
    assert.ok(!('metadata_json' in view) && !('catalogOriginal' in view));
  }
  const targets = ['artists/' + track.artistId, 'artists/' + partner.id, 'albums/' + track.albumId];
  for (const path of targets) {
    const page = await member(path);
    const assigned = page.tracks.find(t => t.id === id);
    assert.equal(assigned.title, 'New title');
    assert.equal(assigned.availability.status, 'source_disabled');
  }
  for (const key of [originalArtist, originalAlbum]) {
    const upstreamPage = { id: key, tracks: [upstream], total: 1, sections: [{ items: [upstream] }] };
    const projected = await projectCatalog(db, upstreamPage);
    assert.deepEqual(ids(projected), []);
    assert.equal(projected.total, 0);
    assert.deepEqual(projected.sections[0].items, []);
  }
  const find = query => member('tracks/search?type=tracks&q=' + encodeURIComponent(query));
  for (const query of ['New title', 'Partner alias']) {
    assert.deepEqual(ids(await find(query)), [id]);
    assert.deepEqual(ids(await admin(tracks + '?source=youtube&q=' + encodeURIComponent(query))), [id]);
    assert.deepEqual(ids(await admin(tracks + '?source=local&q=' + encodeURIComponent(query))), []);
  }
  assert.deepEqual(ids(await member('tracks?language=zh')), [id]);
  const byLanguage = async (key, language) => (await member(key + '?language=' + language))[key].map(item => item.id).sort();
  assert.deepEqual(await byLanguage('artists', 'zh'), [track.artistId, partner.id].sort());
  assert.deepEqual(await byLanguage('albums', 'zh'), [track.albumId]);
  assert.deepEqual(await byLanguage('artists', 'en'), []);
  assert.deepEqual(await byLanguage('albums', 'en'), []);
  const rev2 = await revision(member);
  const removed = await admin(song, 'DELETE', { expectedUpdatedAt: edited.updatedAt, confirmDelete: true });
  assert.deepEqual(removed, { id, removed: true });
  for (const language of ['en', 'zh']) {
    assert.deepEqual(await byLanguage('artists', language), []);
    assert.deepEqual(await byLanguage('albums', language), []);
  }
  assert.ok(await revision(member) > rev2);
  await admin(song, 'GET', undefined, 404);
  for (const path of ['tracks', tracks + '?source=all', tracks + '?source=youtube', ...targets]) {
    assert.ok(!ids(await admin(path)).includes(id));
  }
  for (const query of ['New title', 'Partner alias', 'Upstream', 'One']) assert.deepEqual(ids(await find(query)), []);
  for (const view of [await firstInMix(), (await member('account/history')).tracks[0], await projectCatalog(db, upstream)]) {
    assert.equal(view.id, id);
    assert.equal(view.cataloged, false);
    for (const key of ['artist', 'artistId', 'album', 'albumId', 'language', 'coverUrl', 'title']) {
      assert.equal(view[key], upstream[key], key);
    }
  }
  assert.equal((await report(event)).recorded, 0);
  await admin(song, 'GET', undefined, 404);
  const rev3 = await revision(member);
  const withdrawnEvent = await report({ ...event, eventId: 'next', playedAt: Date.now() });
  assert.equal(withdrawnEvent.recorded, 0);
  assert.deepEqual(withdrawnEvent.deferredEventIds, ['next']);
  assert.equal(await revision(member), rev3);
  await readmit([id]);
  assert.equal((await report({ ...event, eventId: 'after-readmit', playedAt: Date.now() })).recorded, 1);
  assert.ok(await revision(member) > rev3);
  const again = await admin(song);
  assert.equal(again.title, 'Upstream');
  assert.equal(again.cataloged, true);
  assert.equal(again.recordingVersion, before.recordingVersion);
  assert.deepEqual(again.creditedArtists, before.creditedArtists);
  assert.deepEqual(await byLanguage('artists', 'en'), [originalArtist, upstream.artists[2].id].sort());
  assert.deepEqual(await byLanguage('albums', 'en'), [originalAlbum]);
  assert.deepEqual(ids(await find('Two')), [id]);
  assert.deepEqual(ids(await find('Upstream')), [id]);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a mixed credit edit keeps unlinked names by position without inventing identities or losing the source on withdrawal', async t => {
  const { db, admin, member, partner, readmit } = await fixture(t);
  const before = await admin(song);
  const expectedUpdatedAt = before.updatedAt;
  assert.deepEqual(before.creditedArtists.map(a => a.name), ['One', 'Unknown', 'Two']);
  const keep = { keepIndex: 1 };
  const move = [{ id: partner.id }, keep, { id: originalArtist }];
  for (const artistCredits of [[keep, keep], [{ keepIndex: -1 }], [{ keepIndex: 3 }], [{ keepIndex: 0 }],
    [{ keepIndex: 1, name: 'Injected' }], [{ id: null }], [{ id: 'art_missing' }, keep], [null], [], Array(33).fill(keep)]) {
    await admin(song, 'PUT', { expectedUpdatedAt, artistCredits }, 400);
  }
  await admin(song, 'PUT', { expectedUpdatedAt, artistIds: [], artistCredits: move }, 400);
  assert.deepEqual(await admin(song), before);
  const edited = await admin(song, 'PUT', { expectedUpdatedAt, artistCredits: move });
  assert.deepEqual(edited.creditedArtists.map(a => a.id), [partner.id, null, originalArtist]);
  assert.equal(edited.creditedArtists[1].name, 'Unknown');
  assert.equal(edited.artistId, partner.id);
  await admin(song, 'PUT', { expectedUpdatedAt, artistCredits: [keep] }, 409);
  await member('account/play-events', 'POST', { events: [{ eventId: 'mixed', trackId: id, playedAt: Date.now() }] });
  for (const view of [edited, await projectCatalog(db, upstream), await member('tracks/' + id), (await member('account/history')).tracks[0]]) {
    assert.equal(view.artist, 'Duet partner / Unknown / One');
  }
  const guest = await admin(song, 'PUT', { expectedUpdatedAt: (await admin(song)).updatedAt, artistCredits: [keep] });
  assert.equal(guest.artist, 'Unknown');
  assert.equal(guest.artistId, null);
  assert.equal(guest.creditedArtists[0].name, 'Unknown');
  assert.equal((await projectCatalog(db, upstream)).artist, 'Unknown');
  assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM artists WHERE name = 'Unknown'").get().n, 0);
  await admin(song, 'DELETE', { expectedUpdatedAt: guest.updatedAt, confirmDelete: true });
  await readmit([id]);
  assert.deepEqual((await admin(song)).creditedArtists, before.creditedArtists);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('explicit clearing survives upstream metadata, playback and maintenance while cover reset restores upstream', async t => {
  const { db, admin, member, readmit } = await fixture(t);
  const put = async patch => admin(song, 'PUT', { expectedUpdatedAt: (await admin(song)).updatedAt, ...patch });
  const changed = await put({ artist: 'New credit', album: 'New edition', coverRef: 'cover/0011223344556677.png' });
  assert.equal(changed.creditedArtists[0].source, 'local');
  assert.equal(changed.albumSource, 'local');
  assert.equal(changed.customCover, true);
  const cleared = await put({ artistIds: [], albumId: null, language: null, coverRef: null });
  assert.equal(cleared.customCover, false);
  assert.equal(cleared.coverUrl, upstream.coverUrl);
  await member('account/play-events', 'POST', { events: [{ eventId: 'again', trackId: id, playedAt: Date.now() }] });
  assert.equal((await admin('admin/catalog/reconcile', 'POST', { recoverSource: true })).inspected, 0);
  for (const view of [cleared, await projectCatalog(db, upstream), await member('tracks/' + id)]) {
    assert.equal(view.artistId, null);
    assert.equal(view.albumId, null);
    assert.equal(view.album, '');
    assert.equal(view.artist, '');
    assert.equal(view.language, null);
  }
  await admin(song, 'DELETE', { expectedUpdatedAt: cleared.updatedAt, confirmDelete: true });
  await readmit([id]);
  assert.equal((await admin(song)).artist, upstream.artist);
  assert.equal((await admin(song)).albumId, originalAlbum);
});

test('a local recording can credit a registered YouTube artist and album even while the channel is disabled', async t => {
  const { admin, member, track } = await fixture(t);
  const local = await admin(tracks + '/' + track.id, 'PUT',
    { expectedUpdatedAt: track.updatedAt, artistIds: [originalArtist], albumId: originalAlbum });
  assert.equal(local.source, 'local');
  assert.equal(local.creditedArtists[0].source, 'youtube');
  assert.equal(local.albumSource, 'youtube');
  for (const path of ['artists/' + originalArtist, 'albums/' + originalAlbum]) {
    const page = await member(path);
    assert.equal(page.tracks.find(t => t.id === track.id).availability.status, 'available');
    assert.equal(page.tracks.find(t => t.id === id).availability.status, 'source_disabled');
  }
  await member('tracks/trk_youtube_QBcDefGhijk', 'GET', undefined, 503);
});

test('live releases honor manual years and album artists, including clearing, reassignment and untouched fields', async t => {
  const { db, admin, track } = await fixture(t);
  const path = albums + '/' + originalAlbum;
  const change = async fields => admin(path, 'PATCH', { expectedUpdatedAt: (await admin(path)).updatedAt, ...fields });
  const live = { id: originalAlbum, artistId: originalArtist, artist: 'One', artists: [upstream.artists[0]],
    source: 'youtube', year: 1998, title: 'First' };
  const other = { ...live, id: 'alb_youtube_MPREb_other', title: 'Unregistered' };
  const project = () => projectCatalog(db, live);
  const artistPage = async (key, albums) => projectCatalog(db, await withAssignedRecordings({ db }, {
    id: key, source: 'youtube', tracks: [], albums, sections: [{ items: albums }],
  }, {}));
  await change({ displayName: 'New display' });
  assert.equal((await project()).year, 1998);
  assert.equal((await project()).artistId, originalArtist);
  await change({ artistId: null, year: 1997 });
  const cleared = await project();
  assert.equal(cleared.title, 'New display');
  assert.equal(cleared.year, 1997);
  assert.equal(cleared.artistId, null);
  assert.equal(cleared.artist, '');
  assert.deepEqual(cleared.artists, []);
  const old = await artistPage(originalArtist, [live, other]);
  assert.deepEqual(old.albums.map(a => a.id), [other.id]);
  assert.deepEqual(old.sections[0].items.map(a => a.id), [other.id]);
  const second = upstream.artists[2].id;
  await change({ artistId: second });
  const moved = await artistPage(second, []);
  assert.equal(moved.albums[0].id, originalAlbum);
  assert.equal(moved.albums[0].year, 1997);
  assert.equal(moved.albums[0].artistId, second);
  assert.equal((await project()).artists[0].id, second);
  assert.equal((await artistPage(originalArtist, [live])).albums.length, 0);
  const local = await change({ artistId: track.artistId, year: null });
  assert.equal(local.artistSource, 'local');
  const assigned = await project();
  assert.equal(assigned.artistSource, 'local');
  assert.equal(assigned.year, null);
  assert.equal(assigned.artistId, track.artistId);
  assert.equal(assigned.source, 'youtube');
  assert.equal(assigned.artist, 'Local singer');
  assert.equal((await projectCatalog(db, { albums: [live] })).albums[0].artistId, track.artistId);
});

test('the primary and old artist links show the same admitted works and warnings when YouTube is disabled', async t => {
  const { member, track } = await fixture(t);
  const linked = await member('artists/links', 'PUT', {
    artistId: originalArtist, canonicalArtistId: track.artistId, expectedRevision: 0,
  });
  const groupId = linked.links[originalArtist];
  assert.match(groupId, /^art_grp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
  for (const key of [track.artistId, originalArtist]) {
    const page = await member('artists/' + key);
    assert.equal(page.id, key);
    assert.equal(page.canonicalArtistId, groupId);
    assert.deepEqual(ids(page).sort(), [id, track.id].sort());
    assert.deepEqual(page.albums.map(a => a.id).sort(), [originalAlbum, track.albumId].sort());
    assert.deepEqual(page.sourceWarnings, [{ source: 'youtube', code: 'SOURCE_DISABLED' }]);
  }
});

test('concurrent edits cannot create orphan identities or partially replace credits', async t => {
  const { admin, db } = await fixture(t);
  const before = await admin(song);
  const batch = db.batch.bind(db);
  db.batch = async statements => {
    db.batch = batch;
    db.sqlite.prepare("UPDATE tracks SET updated_at = '2026-12-16' WHERE id = ?").run(id);
    return batch(statements);
  };
  await admin(song, 'PUT', { expectedUpdatedAt: before.updatedAt, artist: 'Not committed', album: 'Not committed' }, 409);
  assert.deepEqual((await admin(song)).creditedArtists, before.creditedArtists);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM artists WHERE name = 'Not committed'").get().n, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM albums WHERE title = 'Not committed'").get().n, 0);
});

test('revocation before commit prevents withdrawal and leaves no audit of a successful edit', async t => {
  const { admin, db, alice } = await fixture(t);
  const before = await admin(song);
  const batch = db.batch.bind(db);
  db.batch = async statements => {
    db.batch = batch;
    db.sqlite.prepare('DELETE FROM account_sessions WHERE account_id = ?').run(alice.accountId);
    return batch(statements);
  };
  await admin(song, 'DELETE', { expectedUpdatedAt: before.updatedAt, confirmDelete: true }, 403);
  assert.ok(db.sqlite.prepare('SELECT cataloged_at FROM tracks WHERE id = ?').get(id).cataloged_at);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM audit_events WHERE action = 'catalog.track.withdraw'").get().n, 0);
});

test('local track deletion is refused while playlists, playback, history, checkpoints or saved lyrics reference it', async t => {
  const { db, env, admin, member, bob, partner, track: fixtureTrack } = await fixture(t);
  const local = new LocalSourceProvider();
  const playlistAudio = 'media/audio/0123456789abcdef.mp3';
  const removableAudio = 'media/audio/fedcba9876543210.mp3';
  const objects = new Map([
    [playlistAudio, { bytes: 'audio-one', etag: '"audio-v1"' }],
    [removableAudio, { bytes: 'audio-two', etag: '"audio-v2"' }],
  ]);
  const media = {
    deleted: [],
    async head(key) {
      const object = objects.get(key);
      return object === undefined ? null : { key, size: object.bytes.length, httpEtag: object.etag,
        httpMetadata: { contentType: 'audio/mpeg' } };
    },
    async get(key) {
      const object = objects.get(key);
      return object === undefined ? null : { body: object.bytes };
    },
    async delete(key) { media.deleted.push(key); objects.delete(key); },
  };
  env.MEDIA_BUCKET = media;

  const create = async (title, extra = {}) => (await local.createTrackIdempotent({ db, env },
    { title, artist: 'Local singer', album: 'Local record', ...extra })).track;
  const row = id => db.sqlite.prepare('SELECT * FROM tracks WHERE id = ?').get(id);
  const auditCount = () => db.sqlite.prepare('SELECT COUNT(*) AS n FROM audit_events').get().n;
  const count = (sql, ...args) => db.sqlite.prepare(sql).get(...args).n;
  const refuse = async (track, label) => {
    const before = row(track.id);
    const audits = auditCount();
    const catalogRevision = await revision(member);
    const result = await admin(tracks + '/' + track.id, 'DELETE',
      { expectedUpdatedAt: track.updatedAt, confirmDelete: true }, 409);
    assert.equal(result.error, 'TRACK_IN_USE', label);
    assert.match(result.message, /is still referenced/iu, label);
    assert.deepEqual(row(track.id), before, label + ': recording row is unchanged');
    assert.equal(auditCount(), audits, label + ': no audit event is written');
    assert.equal(await revision(member), catalogRevision, label + ': catalog revision is unchanged');
    assert.ok(objects.has(playlistAudio), label + ': uploaded audio is untouched');
    assert.deepEqual(media.deleted, [], label + ': no media object is deleted');
    return result;
  };

  // A regular playlist (and the favorites below) holds the recording by its stable ID.
  const inPlaylist = await create('Playlist local', { mediaRef: 'audio/0123456789abcdef.mp3' });
  assert.equal(inPlaylist.recordingVersion, '"audio-v1"');
  const { playlist } = await member('account/playlists', 'POST',
    { name: 'Reference mix', trackIds: [inPlaylist.id] }, 201);
  await refuse(inPlaylist, 'playlist item');
  assert.equal((await member('account/playlists/' + playlist.id)).playlist.tracks
    .some(track => track.id === inPlaylist.id), true);

  const favorite = await create('Favorite local');
  db.sqlite.prepare(`INSERT INTO member_playlist_items (playlist_id, track_id, sort_order, added_at)
    VALUES (?, ?, 0, '2026-12-16T00:00:00.000Z')`).run('fav_' + bob.accountId, favorite.id);
  await refuse(favorite, 'favorites playlist item');
  assert.equal(count('SELECT COUNT(*) AS n FROM member_playlist_items WHERE track_id = ?', favorite.id), 1);

  // A play event is also the source of track play counts and listening history.
  const withEvent = await create('Event local');
  db.sqlite.prepare(`INSERT INTO member_play_events (account_id, event_id, track_id, played_at, received_at)
    VALUES (?, ?, ?, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:01.000Z')`)
    .run(bob.accountId, 'delete-ref-event', withEvent.id);
  await refuse(withEvent, 'play event');
  assert.equal(count("SELECT COUNT(*) AS n FROM member_play_events WHERE event_id = 'delete-ref-event'"), 1);

  const withCounts = await create('Counts local');
  db.sqlite.prepare(`INSERT INTO member_track_plays (account_id, track_id, play_count, last_played_at)
    VALUES (?, ?, 1, '2026-12-16T00:00:00.000Z')`).run(bob.accountId, withCounts.id);
  await refuse(withCounts, 'track play counts');
  assert.equal(count('SELECT COUNT(*) AS n FROM member_track_plays WHERE track_id = ?', withCounts.id), 1);

  const withHistory = await create('History local');
  db.sqlite.prepare(`INSERT INTO member_history (account_id, kind, item_id, played_at, event_id, play_count, manual_count)
    VALUES (?, 'track', ?, '2026-12-16T00:00:00.000Z', 'delete-ref-history', 1, 0)`).run(bob.accountId, withHistory.id);
  await refuse(withHistory, 'listening history');
  assert.equal(count('SELECT COUNT(*) AS n FROM member_history WHERE kind = ? AND item_id = ?', 'track', withHistory.id), 1);

  // Saved lyric content: translations live inside the same published artifact.
  const withLyrics = await create('Lyrics local');
  db.sqlite.prepare(`INSERT INTO lyric_records (track_id, recording_version, status, r2_key, r2_etag, has_translation, updated_at)
    VALUES (?, 'v1', 'ready', ?, '"lyric-etag"', 1, '2026-12-16T00:00:00.000Z')`)
    .run(withLyrics.id, 'media/lyrics/' + withLyrics.id + '/artifact.json');
  await refuse(withLyrics, 'saved lyrics');
  assert.equal(count('SELECT COUNT(*) AS n FROM lyric_records WHERE track_id = ?', withLyrics.id), 1);

  // The user's resume checkpoint refers to the current track and to queued tracks.
  const checkpointCurrent = await create('Checkpoint current');
  await member('account/playback-checkpoint', 'PUT', { trackId: checkpointCurrent.id, positionSec: 12 }, 200);
  await refuse(checkpointCurrent, 'checkpoint track');
  const checkpointQueued = await create('Checkpoint queued');
  await member('account/playback-checkpoint', 'PUT',
    { trackId: 'trk_loc_queue_anchor', positionSec: 1, queueTrackIds: [checkpointQueued.id] }, 200);
  await refuse(checkpointQueued, 'checkpoint queue');
  assert.equal(db.sqlite.prepare('SELECT track_id FROM member_playback_checkpoint WHERE account_id = ?')
    .get(bob.accountId).track_id, 'trk_loc_queue_anchor');

  // An unreferenced recording still deletes; its own receipt, credits, loudness
  // row and a not-ready lyric lookup marker cascade with the recording row.
  const removable = (await local.createTrackIdempotent({ db, env }, {
    clientRequestId: 'delete-local-unreferenced', title: 'Removable local',
    artistIds: [partner.id, fixtureTrack.artistId], album: 'Local record',
    mediaRef: 'audio/fedcba9876543210.mp3', trackGainDb: -5.5, trackPeak: 0.9,
  })).track;
  assert.equal(removable.recordingVersion, '"audio-v2"');
  assert.equal(count('SELECT COUNT(*) AS n FROM catalog_upload_receipts WHERE track_id = ?', removable.id), 1);
  assert.equal(count('SELECT COUNT(*) AS n FROM track_contributors WHERE track_id = ?', removable.id), 1);
  assert.equal(count('SELECT COUNT(*) AS n FROM track_audio_properties WHERE track_id = ?', removable.id), 1);
  db.sqlite.prepare(`INSERT INTO lyric_records (track_id, recording_version, status, updated_at)
    VALUES (?, 'v1', 'not_found', '2026-12-16T00:00:00.000Z')`).run(removable.id);

  const deleted = await admin(tracks + '/' + removable.id, 'DELETE',
    { expectedUpdatedAt: removable.updatedAt, confirmDelete: true });
  assert.deepEqual(deleted, { deleted: true, id: removable.id });
  assert.equal(row(removable.id), undefined);
  await admin(tracks + '/' + removable.id, 'GET', undefined, 404);
  for (const table of ['catalog_upload_receipts', 'track_contributors', 'track_audio_properties', 'lyric_records']) {
    assert.equal(count(`SELECT COUNT(*) AS n FROM ${table} WHERE track_id = ?`, removable.id), 0, table);
  }
  assert.ok(objects.has(removableAudio), 'uploaded audio is retained after deletion');
  assert.deepEqual(media.deleted, []);

  // External recordings keep their separate withdrawal path.
  const externalBefore = await admin(song);
  assert.deepEqual(await admin(song, 'DELETE', { expectedUpdatedAt: externalBefore.updatedAt, confirmDelete: true }),
    { id, removed: true });
  assert.equal(db.sqlite.prepare('SELECT cataloged_at FROM tracks WHERE id = ?').get(id).cataloged_at, null);
});

test('group artist detail filters assigned recordings by the requested source', async t => {
  const { member, track } = await fixture(t);
  const created = await member('artist-groups', 'POST', {
    expectedRevision: 0, memberIds: [track.artistId, originalArtist], name: '混合总歌手',
  }, 201);
  const groupId = created.group.id;
  const localOnly = await member(`artists/${groupId}?source=local`);
  assert.deepEqual(ids(localOnly), [track.id]);
  const youtubeOnly = await member(`artists/${groupId}?source=youtube`);
  assert.ok(!ids(youtubeOnly).includes(track.id));
  assert.ok(ids(youtubeOnly).includes(id));
  const all = await member(`artists/${groupId}`);
  assert.deepEqual(new Set(ids(all)), new Set([track.id, id]));
});
