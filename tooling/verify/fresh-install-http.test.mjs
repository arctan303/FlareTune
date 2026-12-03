import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import test from 'node:test';
import * as esbuild from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_readConfig as readWranglerConfig } from 'wrangler';
import { readFreshInstance } from '../../server/src/instance/freshAuth.js';
import { sealExtensionSecrets } from '../../server/src/sources/youtube/crypto.js';
import { PROFILE } from '../../server/src/sources/youtube/player.js';
import { credentialScope } from '../../server/src/sources/youtube/upstream.js';
import { md5 } from '../../server/src/subsonic/md5.js';
import { bundleWorkerModules } from '../dev/bundle-worker-modules.mjs';

const origin = 'https://fresh-install.test';
const setupSecret = 'isolated-fresh-install-synthetic-proof-2026';
const adminPassword = 'local-admin-fixture';
const memberPassword = 'local-member-fixture';
const temporaryPassword = 'local-temp-fixture';

function photoFixturePng(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.alloc(height * (1 + 3 * width)))), chunk('IEND', Buffer.alloc(0))]);
}

test('artist photo routes match a catalog recording and let normal members choose or upload shared photos', { timeout: 45_000 }, async t => {
  const rgba = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
  const landscape = photoFixturePng(1600, 900);
  const square = photoFixturePng(1280, 1280);
  const kugouLandscape = photoFixturePng(1920, 1080);
  const mbid = 'a842c7c7-3373-4cbb-9a6b-ee0634ad1324';
  const autoId = 'art_loc_auto_portrait';
  const manualId = 'art_loc_manual_portrait';
  const noResultId = 'art_loc_no_portrait';
  const albumId = 'art_loc_album_portrait';
  const seen = [];
  const image = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Fixture_Portrait.png/1600px-Fixture_Portrait.png';
  const squareImage = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Fixture_Square.png/1280px-Fixture_Square.png';
  const kugouFullImage = 'https://singerimg.kugou.com/v2/singer_portrait/20260201/0123456789012.jpg';
  const kugouSecondImage = 'https://singerimg.kugou.com/v2/singer_portrait/20260301/0123456789013.jpg';
  let depictsUnavailable = false;
  let depictsDelay = 0;
  let landscapeProfile = false;
  let kugouMode = 'empty';
  const worker = await runtime(t, async request => {
    const url = new URL(request.url);
    seen.push(url.href);
    assert.ok(!request.headers.has('Cookie') && !request.headers.has('Authorization'));
    if (url.hostname === 'songsearch.kugou.com') {
      assert.equal(url.pathname, '/song_search_v2');
      if (kugouMode === 'unavailable') return new Response(null, { status: 503 });
      if (kugouMode !== 'available') return Response.json({ status: 1, data: { lists: [] } });
      const key = url.searchParams.get('keyword').replace(/\s+/gu, ' ').trim();
      const name = key.startsWith('Fixture Kugou') ? 'Fixture Kugou' : 'Fixture Singer';
      const title = key.slice(name.length).trim();
      const id = name === 'Fixture Kugou' ? 5360 : 3520;
      return Response.json({ status: 1, data: { lists: [{ SongName: title || 'Name lookup', Singers: [{ id, name }] }] } });
    }
    if (url.hostname === 'openapicdnretry.kugou.com') {
      assert.equal(url.pathname, '/kmr/v1/author/extend');
      assert.equal(url.searchParams.get('authorimg_type'), '2,3');
      const id = Number(url.searchParams.get('entity_id'));
      return Response.json({ status: 1, data: [{
        base: { author_id: id, author_name: id === 5360 ? 'Fixture Kugou' : 'Fixture Singer' },
        imgs: [{ type: 3, file: 'https://example.invalid/untrusted-artist.jpg' }, { type: 3, file: kugouFullImage.replace('https:', 'http:') },
          { type: 3, file: kugouSecondImage }],
      }] });
    }
    if (url.hostname === 'singerimg.kugou.com') {
      assert.ok([kugouFullImage, kugouSecondImage].includes(url.href));
      const bytes = url.href === kugouFullImage ? kugouLandscape : landscape;
      const range = request.headers.get('Range');
      assert.ok(range === 'bytes=0-65535' || range === null);
      return new Response(bytes, { status: range ? 206 : 200,
        headers: { 'Content-Type': 'image/png', ...(range ? { 'Content-Range': `bytes 0-${bytes.length - 1}/${bytes.length}` } : {}) } });
    }
    if (url.hostname === 'www.wikidata.org') {
      if (url.searchParams.get('action') === 'wbsearchentities') {
        const label = url.searchParams.get('search').replace(/\s+/gu, ' ');
        const id = { 'Fixture Singer': 'Q12', 'Fixture Manual': 'Q32', 'Fixture Song': 'Q49' }[label];
        return Response.json({ search: id ? [{ id, label }] : [] });
      }
      const id = url.searchParams.get('ids');
      if (url.searchParams.get('props') === 'claims') {
        assert.equal(id, 'Q49');
        return Response.json({ entities: { Q49: { claims: { P175: [{ mainsnak: { datavalue: { value: { id: 'Q12' } } } }] } } } });
      }
      return Response.json({ entities: { [id]: { id, labels: { mul: { value: id === 'Q12' ? 'Fixture Singer' : 'Fixture Manual' } },
        claims: { P18: [{ mainsnak: { datavalue: { value: landscapeProfile ? 'Fixture Portrait.png' : 'Fixture Square.png' } } }],
          P434: [{ mainsnak: { datavalue: { value: mbid } } }] } } } });
    }
    if (url.hostname === 'musicbrainz.org') {
      assert.match(url.searchParams.get('query'), new RegExp(`arid:${mbid}.*Fixture Song`, 'u'));
      return new Response(null, { status: 503 });
    }
    if (url.hostname === 'commons.wikimedia.org') {
      const page = (file, thumb, width, height) => ({
        title: `File:${file.replaceAll('_', ' ')}`,
        imageinfo: [{
          mime: 'image/png', width, height, thumbwidth: width, thumbheight: height,
          url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${file}?utm_source=commons.wikimedia.org`,
          thumburl: `${thumb}?utm_source=commons.wikimedia.org&utm_campaign=imageinfo`,
          descriptionurl: `https://commons.wikimedia.org/wiki/File:${file}`,
          extmetadata: { LicenseShortName: { value: 'CC BY 4.0' },
            LicenseUrl: { value: 'https://creativecommons.org/licenses/by/4.0/' }, Artist: { value: '<p>Fixture Credit</p>' } },
        }],
      });
      if (url.searchParams.has('generator')) {
        assert.match(url.searchParams.get('gsrsearch'), /^haswbstatement:P180=Q(?:12|32) filetype:bitmap$/u);
        if (depictsDelay) await new Promise(resolveDelay => setTimeout(resolveDelay, depictsDelay));
        if (depictsUnavailable) return new Response(null, { status: 503 });
        return Response.json({ query: { pages: [page('Fixture_Portrait.png', image, 1600, 900)] } });
      }
      return Response.json({ query: { pages: [landscapeProfile
        ? page('Fixture_Portrait.png', image, 1600, 900) : page('Fixture_Square.png', squareImage, 1280, 1280)] } });
    }
    assert.ok(url.href === image || url.href === squareImage);
    return new Response(url.href === image ? landscape : square, { headers: { 'Content-Type': 'image/png' } });
  });
  const call = client(worker);
  const { DB, MEDIA_BUCKET } = await worker.getBindings('fresh-install');
  const setup = await inspect(await call('/api/auth/verify-setup', { method: 'POST', body: { setupSecret } }), 200);
  await inspect(await call('/api/auth/setup', {
    method: 'POST', body: { proof: setup.proof, username: 'owner', password: adminPassword },
  }), 201);
  const admin = await signIn(call, 'owner', adminPassword);
  await inspect(await call('/api/admin/accounts', { method: 'POST', session: admin,
    body: { username: 'listener', temporaryPassword },
  }), 201);
  const temporary = await signIn(call, 'listener', temporaryPassword);
  await inspect(await call('/api/auth/change-password', { method: 'POST', session: temporary,
    body: { newPassword: memberPassword },
  }), 200);
  const member = await signIn(call, 'listener', memberPassword);
  const stamp = new Date().toISOString();
  for (const [id, name] of [[autoId, 'Fixture Singer'], [manualId, 'Fixture Manual'], [noResultId, 'Fixture Missing'],
    [albumId, 'Fixture Album']]) {
    await DB.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, created_at, updated_at)
      VALUES (?, 'local', ?, ?, ?, ?, ?)`).bind(id, id, name, name.toLowerCase(), stamp, stamp).run();
    await DB.prepare(`INSERT INTO tracks (id, source, source_id, artist_id, title, created_at, updated_at)
      VALUES (?, 'local', ?, ?, 'Fixture Song', ?, ?)`).bind(`trk_${id}`, id, id, stamp, stamp).run();
  }
  await DB.prepare(`UPDATE artists SET metadata_json = ? WHERE id = ?`)
    .bind(JSON.stringify({ artistPhotos: { revision: 0, photo: null, retryAfter: Date.now() + 86_400_000 } }), autoId).run();
  for (let counter = 1; counter <= 4; counter++) {
    await DB.prepare(`INSERT INTO tracks (id, source, source_id, artist_id, title, created_at, updated_at)
      VALUES (?, 'local', ?, ?, ?, ?, ?)`).bind(`trk_0${counter}_auto`, `auto${counter}`, autoId, `A Work ${counter}`, stamp, stamp).run();
  }
  const wideCover = 'cover/0123456789abcdef.png';
  const squareCover = 'cover/0123456789abcdea.png';
  for (const [album, title, artist, cover, bytes] of [
    ['alb_a', 'Own wide cover', albumId, wideCover, landscape],
    ['alb_b', 'Own square cover', noResultId, squareCover, square],
  ]) {
    await MEDIA_BUCKET.put(`media/${cover}`, bytes, { httpMetadata: { contentType: 'image/png' } });
    await DB.prepare(`INSERT INTO albums (id, source, source_id, title, artist_id, cover_ref, created_at, updated_at)
      VALUES (?, 'local', ?, ?, ?, ?, ?, ?)`).bind(album, album, title, artist, cover, stamp, stamp).run();
    await DB.prepare('UPDATE tracks SET album_id = ? WHERE artist_id = ?').bind(album, artist).run();
  }
  await DB.prepare('UPDATE tracks SET album_id = ? WHERE id = ?').bind('alb_a', 'trk_01_auto').run();
  const old = '/api/artist-photo?name=Fixture%20Singer';
  await inspect(await call(old), 401);
  await inspect(await call('/api/artists/resolve?name=Fixture+Singer'), 401);
  assert.deepEqual(await inspect(await call('/api/artists/resolve?name=fixture+singer', { session: member }), 200),
    { artist: { id: autoId, name: 'Fixture Singer', source: 'local' }, status: 'found' });
  assert.deepEqual(await inspect(await call('/api/artists/resolve?name=Fixture+Sing', { session: member }), 200),
    { artist: null, status: 'not_found' });
  assert.deepEqual((await inspect(await call('/api/artist-photo?name=Not+in+catalog', { session: member }), 200)).photos, []);
  const memberRead = { session: member };
  assert.deepEqual((await inspect(await call(old, memberRead), 200)).photos, []);
  await inspect(await call(`/api/artists/${autoId}?limit=1`, memberRead), 200);
  await inspect(await call('/api/tracks/search?q=Fixture&source=local', memberRead), 200);
  await inspect(await call(`/api/artists/${autoId}?visit=1`, memberRead), 200);
  await inspect(await call(`/api/artists/${autoId}?visit=1`, { ...memberRead,
    headers: { 'X-Requested-With': 'FlareTune', Origin: 'https://other.fresh-install.test', 'Sec-Fetch-Site': 'same-site' } }), 200);
  assert.equal(seen.length, 0);
  const memberVisit = { ...memberRead, headers: { 'X-Requested-With': 'FlareTune', 'Sec-Fetch-Site': 'same-origin' } };
  const visited = await inspect(await call(`/api/artists/${autoId}?visit=1`, memberVisit), 200);
  const early = await inspect(await call(old, { session: member }), 200);
  assert.equal(early.photos.length, 1, JSON.stringify(seen));
  assert.equal(visited.coverUrl, early.primary);
  assert.equal(early.photos[0].credit, 'Fixture Credit');
  assert.ok(early.primary.startsWith(`/media/artist-photos/${autoId}/`));
  assert.ok(await MEDIA_BUCKET.head(`media/${early.primary.slice('/media/'.length)}`));
  const before = seen.length;
  const again = await inspect(await call(old, { session: member }), 200);
  assert.equal(again.primary, early.primary);
  const alias = await inspect(await call('/api/artist-photo?name=fixture+singer', { session: member }), 200);
  assert.equal(alias.artist, 'fixture singer');
  assert.deepEqual(alias.artistNames, ['Fixture Singer']);
  assert.equal(seen.length, before);
  const catalog = await inspect(await call('/api/artists?limit=5', { session: member }), 200);
  assert.equal(catalog.artists.find(artist => artist.id === autoId).coverUrl, early.primary);
  assert.deepEqual(catalog.artists.find(artist => artist.id === autoId).metadata.artistPhotos, { photo: {
    source: 'commons', credit: 'Fixture Credit', license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    pageUrl: 'https://commons.wikimedia.org/wiki/File:Fixture_Portrait.png',
  } });
  assert.deepEqual(early.photos.map(({ width, height }) => [width, height]), [[1600, 900]]);
  const linkedId = 'art_youtube_UCFIXTUREartistP0123456789';
  await DB.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, created_at, updated_at)
    VALUES (?, 'youtube', ?, 'Fixture Singer', 'fixture singer', ?, ?)`).bind(linkedId, linkedId.slice('art_youtube_'.length), stamp, stamp).run();
  const linkPath = '/api/artists/links';
  const writeLink = async (canonicalArtistId, expectedRevision, session) => inspect(await call(linkPath, {
    method: 'PUT', session, body: { artistId: linkedId, canonicalArtistId, expectedRevision },
  }), 200);
  const candidates = await inspect(await call(`${linkPath}?q=Fixture+Singer`, memberRead), 200);
  assert.ok(candidates.artists.some(artist => artist.id === linkedId && artist.canonicalArtistId === linkedId));
  await inspect(await call(linkPath, { method: 'PUT', body: { artistId: linkedId, canonicalArtistId: autoId, expectedRevision: 0 } }), 401);
  assert.deepEqual(await writeLink(autoId, 0, member), { revision: 1, links: { [linkedId]: autoId } });
  const grouped = await inspect(await call(`/api/artists/${linkedId}`, { session: admin }), 200);
  assert.equal(grouped.canonicalArtistId, autoId);
  assert.equal(grouped.coverUrl, early.primary);
  assert.deepEqual(grouped.artistAliases.map(artist => artist.id), [autoId, linkedId]);
  assert.deepEqual(await writeLink(null, 1, member), { revision: 2, links: {} });
  assert.deepEqual((await inspect(await call(`/api/artist-photo?id=${noResultId}`, { session: member }), 200)).photos, []);
  await inspect(await call(`/api/artists/${noResultId}?visit=1`, memberVisit), 200);
  await inspect(await call(`/api/artists/${noResultId}?visit=1`, memberVisit), 200);
  assert.equal(seen.length, before + 1);

  const workspace = `/api/artists/${manualId}/photos`;
  const automatic = artistId => `/api/artists/${artistId}/photos/automatic`;
  const upload = `${workspace}/upload?expectedRevision=1`;
  await inspect(await call(workspace), 401);
  await inspect(await call(automatic(autoId), { method: 'POST', body: { expectedRevision: 1 } }), 401);
  await inspect(await call(`${workspace}/candidates`, { method: 'POST', body: {} }), 401);
  assert.deepEqual(await inspect(await call(workspace, { session: member }), 200), { revision: 0, photos: [], mode: null });
  const { candidates: [candidate] } = await inspect(await call(`${workspace}/candidates`, { method: 'POST', session: member, body: {} }), 200);
  assert.equal(candidate.width, 1600);
  await inspect(await call(`/api/artists/${noResultId}/photos`, {
    method: 'PUT', session: member, body: { expectedRevision: 0, candidateId: candidate.id },
  }), 400);
  const chosen = await inspect(await call(workspace, {
    method: 'PUT', session: member, body: { expectedRevision: 0, candidateId: candidate.id },
  }), 200);
  assert.equal(chosen.revision, 1);
  assert.equal(chosen.mode, 'manual');
  assert.equal(chosen.photos[0].source, 'commons');
  await inspect(await call(workspace, { method: 'PUT', session: member,
    body: { expectedRevision: 0, candidateId: candidate.id },
  }), 409);
  assert.equal((await call(chosen.photos[0].url)).status, 401);
  assert.equal((await call(chosen.photos[0].url, { session: member, method: 'HEAD' })).headers.get('Content-Type'), 'image/png');
  await inspect(await call(upload, { method: 'PUT', body: rgba, headers: { 'Content-Type': 'image/png' } }), 401);
  await inspect(await call(upload, { method: 'PUT', session: member, body: new Uint8Array(16), headers: { 'Content-Type': 'image/png' } }), 415);
  const oversized = Buffer.from(rgba);
  oversized.writeUInt32BE(5500, 16);
  oversized.writeUInt32BE(4500, 20);
  await inspect(await call(upload, { method: 'PUT', session: member, body: oversized, headers: { 'Content-Type': 'image/png' } }), 413);
  const replaced = await inspect(await call(upload, { method: 'PUT', session: member, body: rgba,
    headers: { 'Content-Type': 'image/png', 'X-FlareTune-Media-Size': String(rgba.length) },
  }), 200);
  assert.equal(replaced.revision, 2);
  assert.notEqual(replaced.photos[0].url, chosen.photos[0].url);
  assert.equal(replaced.photos[0].source, 'upload');
  assert.equal((await call(chosen.photos[0].url, { session: member })).status, 404);
  const current = await call(replaced.photos[0].url, { session: member });
  assert.equal(current.status, 200);
  assert.deepEqual(Buffer.from(await current.arrayBuffer()), rgba);
  const requests = seen.length;
  assert.equal((await inspect(await call(`/api/artist-photo?id=${manualId}`, { session: member }), 200)).primary, replaced.photos[0].url);
  assert.equal(requests, seen.length);

  const exactWorkspace = `/api/artists/${autoId}/photos`;
  const { candidates: exactCandidates } = await inspect(await call(`${exactWorkspace}/candidates`, {
    method: 'POST', session: member, body: {},
  }), 200);
  assert.deepEqual(exactCandidates.map(photo => [photo.source, photo.width, photo.height]), [['commons', 1600, 900], ['commons', 1280, 1280]]);
  const squareChoice = await inspect(await call(exactWorkspace, {
    method: 'PUT', session: member, body: { expectedRevision: 1, candidateId: exactCandidates[1].id },
  }), 200);
  assert.equal(squareChoice.mode, 'manual');
  await inspect(await call(automatic(autoId), { method: 'POST', session: member, body: { expectedRevision: 1 } }), 409);
  const restored = await inspect(await call(automatic(autoId), { method: 'POST', session: member, body: { expectedRevision: 2 } }), 200);
  assert.equal(restored.outcome, 'updated');
  assert.equal(restored.revision, 3);
  assert.equal(restored.mode, 'automatic');
  assert.equal(restored.photos[0].width, 1600);
  assert.equal((await inspect(await call(automatic(autoId), {
    method: 'POST', session: member, body: { expectedRevision: 3 },
  }), 200)).outcome, 'unchanged');

  const squareUpload = await inspect(await call(`/api/artists/${noResultId}/photos/upload?expectedRevision=0`, {
    method: 'PUT', session: member, body: square, headers: { 'Content-Type': 'image/png' },
  }), 200);
  const noWideMatch = await inspect(await call(automatic(noResultId), { method: 'POST', session: member, body: { expectedRevision: 1 } }), 200);
  assert.deepEqual(noWideMatch, { ...squareUpload, outcome: 'no_match' });

  const localChoice = await inspect(await call(automatic(albumId), { method: 'POST', session: member, body: { expectedRevision: 0 } }), 200);
  assert.equal(localChoice.outcome, 'updated');
  assert.equal(localChoice.mode, 'automatic');
  const [{ source, albumTitle, width, height, isRealArtist, url }] = localChoice.photos;
  assert.deepEqual({ source, albumTitle, width, height, isRealArtist }, {
    source: 'local_album', albumTitle: 'Own wide cover', width: 1600, height: 900, isRealArtist: false,
  });
  assert.deepEqual(Buffer.from(await (await call(url, { session: member })).arrayBuffer()), landscape);
  assert.equal((await inspect(await call(automatic(albumId), {
    method: 'POST', session: member, body: { expectedRevision: 1 },
  }), 200)).outcome, 'unchanged');

  await DB.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, created_at, updated_at)
    VALUES ('art_loc_same_name', 'local', 'same', 'Fixture  Singer', 'fixture singer', ?, ?)`).bind(stamp, stamp).run();
  assert.deepEqual(await inspect(await call('/api/artists/resolve?name=Fixture+Singer', { session: member }), 200),
    { artist: null, status: 'not_found' });

  depictsUnavailable = true;
  await DB.prepare(`INSERT INTO tracks (id, source, source_id, artist_id, title, created_at, updated_at)
    VALUES ('trk_partial_auto', 'local', 'partial', 'art_loc_same_name', 'Fixture Song', ?, ?)`).bind(stamp, stamp).run();
  assert.deepEqual((await inspect(await call('/api/artist-photo?id=art_loc_same_name', { session: member }), 200)).photos, []);
  await inspect(await call('/api/artists/art_loc_same_name?visit=1', memberVisit), 200);
  const pending = await DB.prepare("SELECT json_extract(metadata_json, '$.artistPhotos.retryAfter') AS retryAfter FROM artists WHERE id = 'art_loc_same_name'").first();
  assert.ok(pending.retryAfter > Date.now() && pending.retryAfter <= Date.now() + 300_000);
  const partial = await inspect(await call(`${exactWorkspace}/candidates`, { method: 'POST', session: member, body: {} }), 200);
  assert.deepEqual(partial.candidates.map(photo => [photo.width, photo.height]), [[1280, 1280]]);

  await inspect(await call(`${exactWorkspace}/upload?expectedRevision=3`, {
    method: 'PUT', session: member, body: square, headers: { 'Content-Type': 'image/png' },
  }), 200);
  await inspect(await call(automatic(autoId), { method: 'POST', session: member, body: { expectedRevision: 4 } }), 503);
  depictsDelay = 6800;
  landscapeProfile = true;
  kugouMode = 'unavailable';
  const fromFastSource = await inspect(await call(automatic(autoId), {
    method: 'POST', session: member, body: { expectedRevision: 4 },
  }), 200);
  assert.equal(fromFastSource.outcome, 'updated');
  assert.deepEqual(fromFastSource.photos.map(photo => [photo.width, photo.height]), [[1600, 900]]);

  depictsDelay = 0;
  depictsUnavailable = false;
  kugouMode = 'available';
  const { candidates: multiSource } = await inspect(await call(`${exactWorkspace}/candidates`, {
    method: 'POST', session: member, body: {},
  }), 200);
  assert.deepEqual(multiSource.map(photo => [photo.source, photo.width, photo.height]),
    [['kugou', 1920, 1080], ['commons', 1600, 900], ['kugou', 1600, 900]]);
  const fromKugou = await inspect(await call(automatic(autoId), {
    method: 'POST', session: member, body: { expectedRevision: 5 },
  }), 200);
  const [winner] = fromKugou.photos;
  assert.equal(winner.source, 'kugou');
  assert.equal(winner.pageUrl, 'https://pc.service.kugou.com/yueku/v9/singer/home/3520-0-1-o.html');
  assert.equal(winner.remoteRef, undefined);
  assert.deepEqual(Buffer.from(await (await call(winner.url, { session: member })).arrayBuffer()), kugouLandscape);
  const secondKugouPhoto = multiSource.find(photo => photo.source === 'kugou' && photo.width === 1600);
  const manualKugou = await inspect(await call(exactWorkspace, {
    method: 'PUT', session: member, body: { expectedRevision: 6, candidateId: secondKugouPhoto.id },
  }), 200);
  assert.equal(manualKugou.photos[0].pageUrl, winner.pageUrl);
  const betterKugou = await inspect(await call(automatic(autoId), {
    method: 'POST', session: member, body: { expectedRevision: 7 },
  }), 200);
  assert.equal(betterKugou.photos[0].width, 1920);
  assert.notEqual(betterKugou.photos[0].url, manualKugou.photos[0].url);

  const duplicateId = 'art_loc_single_recording';
  await DB.prepare(`INSERT INTO artists (id, source, source_id, name, name_norm, created_at, updated_at)
    VALUES (?, 'local', ?, 'Fixture Kugou', 'fixture kugou', ?, ?)`).bind(duplicateId, duplicateId, stamp, stamp).run();
  for (const [index, title] of ['Same Song', ' SAME   SONG '].entries()) {
    const track = `trk_only_recording_${index}`;
    await DB.prepare(`INSERT INTO tracks (id, source, source_id, artist_id, title, created_at, updated_at)
      VALUES (?, 'local', ?, ?, ?, ?, ?)`).bind(track, track, duplicateId, title, stamp, stamp).run();
  }
  const kugouRequestCount = seen.filter(value => new URL(value).hostname === 'songsearch.kugou.com').length;
  const noSecondRecording = await inspect(await call(automatic(duplicateId), {
    method: 'POST', session: member, body: { expectedRevision: 0 },
  }), 200);
  assert.equal(noSecondRecording.outcome, 'no_match');
  assert.equal(seen.filter(value => new URL(value).hostname === 'songsearch.kugou.com').length, kugouRequestCount);
  const manualOnly = await inspect(await call(`/api/artists/${duplicateId}/photos/candidates`, {
    method: 'POST', session: member, body: {},
  }), 200);
  assert.equal(manualOnly.candidates.filter(photo => photo.source === 'kugou').length, 2);
});

async function runtime(t, outboundService = () => { throw new Error('External requests are disabled in this fixture'); }) {
  const sourceRoot = process.env.FLARETUNE_WORKER_SOURCE_ROOT || fileURLToPath(new URL('../../', import.meta.url));
  const config = readWranglerConfig({ config: resolve(sourceRoot, 'wrangler.toml') });
  const mediaRuntime = config.durable_objects.bindings.find(({ name }) => name === 'YTM_MEDIA_RUNTIME');
  assert.ok(mediaRuntime && !mediaRuntime.script_name, 'Fresh installations need a same-Worker YouTube media runtime');
  const useSQLite = config.migrations.some(({ new_sqlite_classes }) => new_sqlite_classes?.includes(mediaRuntime.class_name));
  assert.ok(useSQLite, 'Fresh installations must create the YouTube media runtime with SQLite storage');
  const entryPoint = resolve(sourceRoot, config.main);
  const bundle = await bundleWorkerModules({ esbuild, entryPoint, buildOptions: { absWorkingDir: sourceRoot } });
  const workers = [{
    name: 'fresh-install',
    ...bundle,
    compatibilityDate: config.compatibility_date,
    bindings: { SETUP_SECRET: setupSecret },
    d1Databases: ['DB'],
    r2Buckets: ['MEDIA_BUCKET'],
    kvNamespaces: config.kv_namespaces.map(({ binding }) => binding),
    durableObjects: { [mediaRuntime.name]: { className: mediaRuntime.class_name, useSQLite } },
    outboundService,
  }];
  const worker = new Miniflare(convertV4MiniflareOptions({ workers }));
  t.after(() => worker.dispose());
  return worker;
}

function client(worker) {
  return async (path, { method = 'GET', body, session, headers = {} } = {}) => {
    const metadata = new Headers(headers);
    metadata.set('CF-Connecting-IP', '192.0.2.6');
    if (method !== 'GET' && method !== 'HEAD') {
      metadata.set('Origin', origin);
      metadata.set('X-Requested-With', 'FlareTune');
      if (body && !metadata.has('Content-Type')) {
        metadata.set('Content-Type', 'application/json');
        body = JSON.stringify(body);
      }
    }
    if (session) {
      metadata.set('Cookie', session.cookie);
      metadata.set('X-CSRF-Token', session.data.csrfToken);
    }
    return worker.dispatchFetch(origin + path, { method, body, headers: metadata });
  };
}

async function inspect(response, status) {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  assert.equal(body.ok, status < 400);
  return body.data ?? body;
}

async function signIn(call, username, password) {
  const response = await call('/api/auth/login', { method: 'POST', body: { username, password } });
  const cookie = response.headers.get('Set-Cookie');
  const data = await inspect(response, 200);
  assert.match(cookie, /^__Host-ft_session=/u);
  assert.match(cookie, /; HttpOnly; SameSite=Strict; .*; Secure$/u);
  return { data, cookie: cookie.split(';', 1)[0] };
}

test('native lyrics use the admin-configured model and publish a member draft once', { timeout: 45_000 }, async t => {
  const providerKey = 'synthetic-deepseek-test-key';
  let modelRequests = 0;
  let beforeModelResponse = null;
  const worker = await runtime(t, async request => {
    const url = new URL(request.url);
    assert.equal(url.href, 'https://api.deepseek.com/chat/completions');
    assert.equal(request.headers.get('Authorization'), 'Bearer ' + providerKey);
    assert.equal(request.headers.has('Cookie'), false);
    const input = await request.json();
    assert.equal(input.model, 'deepseek-chat');
    assert.deepEqual(JSON.parse(input.messages.at(-1).content), { lines: ['The moon above the harbor'], skipLines: [] });
    modelRequests++;
    await beforeModelResponse?.();
    return Response.json({ choices: [{ message: { content: '{"lines":["港湾上空的月亮"]}' } }] });
  });
  const call = client(worker);
  const { DB, MEDIA_BUCKET } = await worker.getBindings('fresh-install');
  const setup = await inspect(await call('/api/auth/verify-setup', { method: 'POST', body: { setupSecret } }), 200);
  await inspect(await call('/api/auth/setup', {
    method: 'POST', body: { proof: setup.proof, username: 'owner', password: adminPassword },
  }), 201);
  const admin = await signIn(call, 'owner', adminPassword);
  await inspect(await call('/api/admin/accounts', { method: 'POST', session: admin,
    body: { username: 'listener', temporaryPassword },
  }), 201);
  const limited = await signIn(call, 'listener', temporaryPassword);
  await inspect(await call('/api/auth/change-password', { method: 'POST', session: limited, body: { newPassword: memberPassword } }), 200);
  const member = await signIn(call, 'listener', memberPassword);
  const policyPath = '/api/admin/lyrics/settings';
  await inspect(await call(policyPath, { session: member }), 403);
  const policy = await inspect(await call(policyPath, { session: admin }), 200);
  const configuredPolicy = await inspect(await call(policyPath, { method: 'PUT', session: admin,
    body: { expectedRevision: policy.revision, value: { ...policy.value, onlineEnabled: false, targetLanguage: 'zh' } },
  }), 200);
  assert.equal(configuredPolicy.revision, policy.revision + 1);
  const providerPath = '/api/admin/ai/providers';
  await inspect(await call(providerPath, { session: member }), 403);
  const provider = await inspect(await call(providerPath, { method: 'POST', session: admin,
    body: { kind: 'deepseek', name: 'Fixture provider', apiKey: providerKey },
  }), 201);
  assert.equal(provider.hasKey, true);
  assert.doesNotMatch(JSON.stringify(provider), /synthetic-deepseek-test-key/);
  const encrypted = await DB.prepare('SELECT api_key_enc, api_key_iv FROM ai_providers WHERE id = ?').bind(provider.id).first();
  assert.ok(encrypted.api_key_iv);
  assert.notEqual(encrypted.api_key_enc, providerKey);
  const legacyPlan = await inspect(await call('/api/admin/ai/profiles', { method: 'POST', session: admin,
    body: { providerId: provider.id, model: 'deepseek-chat', purpose: 'lyrics_translation', isDefault: true },
  }), 201);
  const plansPath = '/api/admin/ai/plans';
  await inspect(await call(plansPath, { session: member }), 403);
  const available = await inspect(await call(plansPath, { session: admin }), 200);
  assert.equal(available.plans[0].id, legacyPlan.id);
  assert.equal(available.plans[0].hasKey, true);
  const plan = await inspect(await call(plansPath, { method: 'POST', session: admin,
    body: { name: 'Unified fixture', kind: 'deepseek', model: 'deepseek-chat', apiKey: providerKey },
  }), 201);
  assert.equal(plan.model, 'deepseek-chat');
  assert.equal(plan.isDefault, false);
  const selected = await inspect(await call(policyPath, { method: 'PUT', session: admin,
    body: { expectedRevision: configuredPolicy.revision, value: { ...configuredPolicy.value, aiProfileId: plan.id } },
  }), 200);
  assert.equal(selected.value.aiProfileId, plan.id);
  await inspect(await call(plansPath + '/' + plan.id, { method: 'DELETE', session: admin,
    body: { expectedUpdatedAt: plan.updatedAt, expectedProviderUpdatedAt: plan.providerUpdatedAt },
  }), 409);
  const filename = '0102030405060708.mp3';
  const audio = Uint8Array.from([73, 68, 51, 4, 5, 6, 7, 8]);
  const upload = await inspect(await call('/api/admin/catalog/media/audio/' + filename, {
    method: 'PUT', session: admin, body: audio, headers: {
      'Content-Type': 'audio/mpeg', 'X-FlareTune-Media-Size': String(audio.length),
    },
  }), 201);
  const { track } = await inspect(await call('/api/admin/catalog/tracks', {
    method: 'POST', session: admin, body: { clientRequestId: 'translate-fixture', title: 'Harbor', language: 'en', mediaRef: upload.path },
  }), 201);
  const lyricPath = '/api/tracks/' + track.id + '/lyrics';
  const workspace = await inspect(await call(lyricPath + '/workspace', { session: member }), 200);
  assert.equal(workspace.aiCompletionEnabled, true);
  const preview = await inspect(await call(lyricPath + '/preview', {
    method: 'POST', session: member, body: { lrc: '[00:02.05]The moon above the harbor' },
  }), 200);
  assert.equal(preview.asset.original.lines[0].time, 2.05);
  const version = { etag: workspace.etag, expectedRevision: workspace.revision, recordingVersion: workspace.recordingVersion };
  const translation = await call(lyricPath + '/translate', {
    method: 'POST', session: member, body: { ...version, lines: preview.asset.original.lines, translationLanguage: 'ja' },
  });
  assert.equal(translation.headers.get('X-Accel-Buffering'), 'no');
  assert.equal(translation.headers.get('Referrer-Policy'), 'no-referrer');
  const draft = await inspect(translation, 200);
  assert.equal(draft.translationLanguage, 'zh');
  assert.equal(draft.lines[0].tlyric, '港湾上空的月亮');
  assert.equal(await DB.prepare('SELECT track_id FROM lyric_records WHERE track_id = ?').bind(track.id).first(), null);
  const saveBody = { ...version, lines: draft.lines.map(line => ({ ...line, endTime: 4.125 })),
    translationLanguage: draft.translationLanguage, aiReceipt: draft.receipt };
  await inspect(await call(lyricPath, { method: 'PUT', body: saveBody }), 401);
  const publish = () => call(lyricPath, { method: 'PUT', session: member, body: saveBody });
  await inspect(await publish(), 200);
  await inspect(await publish(), 409);
  const published = await DB.prepare('SELECT revision,r2_key FROM lyric_records WHERE track_id = ?').bind(track.id).first();
  assert.equal(published.revision, 1);
  assert.ok(await MEDIA_BUCKET.head(published.r2_key));
  const playback = await inspect(await call(lyricPath, { session: admin }), 200);
  assert.deepEqual(playback.translation.lines, ['港湾上空的月亮']);
  assert.equal(playback.lines[0].endTime, 4.125);
  assert.equal(modelRequests, 1);
  beforeModelResponse = () => DB.prepare('UPDATE lyric_records SET revision = 2 WHERE track_id = ?').bind(track.id).run();
  const late = await call(lyricPath + '/translate', { method: 'POST', session: member,
    body: { expectedRevision: playback.revision, etag: playback.etag, recordingVersion: playback.recordingVersion,
      lines: preview.asset.original.lines } });
  assert.equal(late.status, 200);
  assert.match(await late.text(), /^\s+\{"ok":false,"code":409,"error":"LYRIC_RESULT_CHANGED"/u);
});

test('real Worker claims an empty D1 once and gates private R2 catalog, stream, range and revoke', { timeout: 45_000 }, async t => {
  const publicVideo = 'dQw4w9WgXcQ';
  const privateVideo = 'h3fWv6rBp5Q';
  let mediaCalls = 0;
  let invisibleChecks = 0;
  const worker = await runtime(t, async request => {
    const url = new URL(request.url);
    for (const header of ['Cookie', 'Authorization', 'X-FlareTune-YouTube-Epoch']) {
      assert.equal(request.headers.has(header), false);
    }
    if (url.hostname === 'www.youtube.com' && url.pathname === '/oembed') {
      const id = new URL(url.searchParams.get('url')).searchParams.get('v');
      if (id === privateVideo) {
        invisibleChecks++;
        return new Response(null, { status: 403 });
      }
      assert.equal(id, publicVideo);
      return Response.json({ type: 'video', version: '1.0', provider_name: 'YouTube',
        provider_url: 'https://www.youtube.com/',
        html: '<iframe src="https://www.youtube.com/embed/' + id + '?feature=oembed"></iframe>' });
    }
    if (url.hostname === 'test.googlevideo.com' && url.pathname === '/media-fixture') {
      mediaCalls++;
      assert.equal(request.headers.get('Range'), 'bytes=0-3');
      assert.equal(request.headers.get('If-Range'), '"fixture"');
      return new Response(request.method === 'HEAD' ? null : Uint8Array.of(10, 20, 30, 40), {
        status: 206,
        headers: { 'Content-Type': 'audio/webm', 'Content-Range': 'bytes 0-3/8', 'Content-Length': '4' },
      });
    }
    throw new Error('Unexpected YouTube fixture request');
  });
  const call = client(worker);
  const { DB, MEDIA_BUCKET, YTM_KV } = await worker.getBindings('fresh-install');
  assert.deepEqual(await inspect(await call('/api/instance/status'), 200),
    { state: 'setup_required', schemaVersion: 0, targetVersion: 1 });
  const setup = await inspect(await call('/api/auth/verify-setup', { method: 'POST', body: { setupSecret } }), 200);
  assert.ok(setup.proof);
  assert.equal(await DB.prepare("SELECT name FROM sqlite_schema WHERE name = 'accounts'").first(), null);
  const claims = await Promise.all(['owner', 'other-admin'].map(username =>
    call('/api/auth/setup', { method: 'POST', body: { proof: setup.proof, username, password: adminPassword } })));
  const statuses = claims.map(response => response.status).sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409], await Promise.all(claims.map(r => r.text())));
  assert.equal((await DB.prepare('SELECT COUNT(*) AS total FROM accounts').first()).total, 1);
  assert.equal(await DB.prepare("SELECT id FROM extensions WHERE id = 'roam'").first(), null);
  assert.equal((await inspect(await call('/api/instance/status'), 200)).state, 'ready');
  const { username } = await DB.prepare('SELECT username FROM accounts').first();
  const admin = await signIn(call, username, adminPassword);
  const own = (await inspect(await call('/api/admin/accounts', { session: admin }), 200)).accounts[0];
  await inspect(await call(`/api/admin/accounts/${own.accountId}`, {
    method: 'PATCH', session: admin, body: { expectedUpdatedAt: own.updatedAt, status: 'disabled' },
  }), 409);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS total FROM audit_events WHERE action = 'account.update'").first()).total, 0);
  const memberSpec = await inspect(await call('/api/admin/accounts', {
    method: 'POST', session: admin, body: { username: 'listener', temporaryPassword },
  }), 201);
  const limited = await signIn(call, 'listener', temporaryPassword);
  assert.equal(limited.data.mustChangePassword, true);
  await inspect(await call('/api/tracks', { session: limited }), 403);
  await inspect(await call('/api/auth/change-password', {
    method: 'POST', session: limited, body: { newPassword: memberPassword },
  }), 200);
  await inspect(await call('/api/tracks', { session: limited }), 401);
  const member = await signIn(call, 'listener', memberPassword);
  assert.equal(member.data.user.accountId, memberSpec.account.accountId);
  assert.deepEqual(await inspect(await call('/api/auth/google/status'), 200), { enabled: false, nativeEnabled: false });
  await inspect(await call('/api/admin/google', { session: member }), 403);
  await inspect(await call('/api/admin/google', { session: admin }), 200);
  const googleSelf = await inspect(await call('/api/account/google', { session: member }), 200);
  assert.equal(googleSelf.bound, false);
  await inspect(await call('/api/speakers'), 401);
  await inspect(await call('/api/speakers/unknown', { session: member }), 404);
  const speakerStatus = await inspect(await call('/api/speakers', { session: member }), 200);
  assert.equal(speakerStatus.connected, false);
  assert.equal((await call('/speaker-media/audio.mp3', { method: 'HEAD' })).status, 403);
  const subsonicPath = '/api/account/subsonic';
  const subsonic = await inspect(await call(subsonicPath, { session: member }), 200);
  assert.equal(subsonic.enabled, false);
  const salt = 'local-smoke-salt';
  const clientArgs = new URLSearchParams({ u: 'listener', t: md5(memberPassword + salt), s: salt, v: '1.16.1', c: 'Workerd', f: 'json' });
  const rest = (name, options, extra = {}) => call('/rest/' + name + '.view?' + new URLSearchParams([...clientArgs, ...Object.entries(extra)]), options);
  assert.equal((await (await rest('ping')).json())['subsonic-response'].status, 'failed');
  const allowed = await inspect(await call(subsonicPath, { method: 'PUT', session: member,
    body: { enabled: true, currentPassword: memberPassword, expectedRevision: subsonic.revision },
  }), 200);
  assert.equal(allowed.enabled, true);
  assert.equal((await (await rest('ping')).json())['subsonic-response'].status, 'ok');
  await inspect(await call('/api/admin/accounts', { session: member }), 403);
  const youtubePath = '/api/admin/extensions/youtube';
  await inspect(await call(youtubePath, { session: member }), 403);
  const youtube = await inspect(await call(youtubePath, { session: admin }), 200);
  assert.equal(youtube.enabled, false);
  assert.equal(youtube.hasCredentials, false);
  const toggle = (enabled, expectedRevision, session = admin) =>
    call(`${youtubePath}/state`, { method: 'PUT', session, body: { enabled, expectedRevision } });
  await inspect(await toggle(true, youtube.revision, member), 403);
  const enabled = await inspect(await toggle(true, youtube.revision), 200);
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.revision, youtube.revision + 1);
  await inspect(await toggle(false, youtube.revision), 409);
  const disabled = await inspect(await toggle(false, enabled.revision), 200);
  assert.equal(disabled.enabled, false);
  await inspect(await call('/media/tracks/trk_youtube_dQw4w9WgXcQ'), 401);
  const blockedSource = await inspect(await call('/media/tracks/trk_youtube_dQw4w9WgXcQ', { session: member }), 503);
  assert.equal(blockedSource.error, 'SOURCE_DISABLED');
  const reenabled = await inspect(await toggle(true, disabled.revision), 200);
  const { epoch } = await DB.prepare("SELECT epoch FROM extensions WHERE id='youtube'").first();
  const credentials = { clientId: 'fixture-client', clientSecret: 'fixture-secret', refreshToken: 'fixture-refresh' };
  const { secretsEnc, secretsIv } = await sealExtensionSecrets({ SETUP_SECRET: setupSecret }, { binding: { credentials } });
  await DB.prepare("UPDATE extensions SET secrets_enc=?, secrets_iv=? WHERE id='youtube'").bind(secretsEnc, secretsIv).run();
  const scope = await credentialScope(credentials, epoch);
  for (const id of [publicVideo, privateVideo]) {
    await YTM_KV.put(['yt:stream', scope, PROFILE, id].join(':'), JSON.stringify({
      id, expiresAt: Date.now() + 3600000,
      formats: [{ itag: 251, url: 'https://test.googlevideo.com/media-fixture',
        mime_type: 'audio/webm; codecs="opus"', has_audio: true, has_video: false }],
    }));
  }
  const mediaHeaders = { Range: 'bytes=0-3', 'If-Range': '"fixture"', Authorization: 'Bearer browser-fixture' };
  const mediaPath = '/media/tracks/trk_youtube_' + publicVideo;
  const youtubeRange = await call(mediaPath, { session: member, headers: mediaHeaders });
  assert.equal(youtubeRange.status, 206, await youtubeRange.clone().text());
  assert.equal(youtubeRange.headers.get('Content-Range'), 'bytes 0-3/8');
  assert.deepEqual(new Uint8Array(await youtubeRange.arrayBuffer()), Uint8Array.of(10, 20, 30, 40));
  const youtubeHead = await call(mediaPath, { method: 'HEAD', session: member, headers: mediaHeaders });
  assert.equal(youtubeHead.status, 206);
  assert.equal((await youtubeHead.arrayBuffer()).byteLength, 0);
  const hidden = await inspect(await call('/media/tracks/trk_youtube_' + privateVideo, {
    session: member, headers: mediaHeaders,
  }), 404);
  assert.equal(hidden.error, 'YOUTUBE_VIDEO_NOT_PUBLIC');
  assert.equal(mediaCalls, 2);
  assert.equal(invisibleChecks, 1);
  const actorPath = '/audio/' + publicVideo;
  assert.equal((await call(actorPath, { session: member })).status, 404);
  const ns = await worker.getDurableObjectNamespace('YTM_MEDIA_RUNTIME', 'fresh-install');
  const actor = ns.get(ns.idFromName(epoch));
  const actorUrl = 'https://youtube-media.internal' + actorPath;
  assert.equal((await actor.fetch(actorUrl)).status, 403);
  assert.equal((await actor.fetch(actorUrl, { headers: { 'X-FlareTune-YouTube-Epoch': crypto.randomUUID() } })).status, 409);
  assert.equal(mediaCalls, 2);
  const publicTrackId = `trk_youtube_${publicVideo}`;
  assert.equal(await DB.prepare('SELECT id FROM tracks WHERE id = ?').bind(publicTrackId).first(), null);
  assert.equal((await inspect(await call(`/api/tracks/trk_youtube_${privateVideo}/lyrics/workspace`, { session: member }), 404))
    .error, 'TRACK_NOT_FOUND');
  const preparedAt = new Date().toISOString();
  await DB.prepare(`INSERT INTO tracks (id, source, source_id, title, recording_version, source_verified_at, created_at, updated_at)
    VALUES (?, 'youtube', ?, 'Verified lyrics-only fixture', 'yt-recording', ?, ?, ?)`)
    .bind(publicTrackId, publicVideo, preparedAt, preparedAt, preparedAt).run();
  const externalLyrics = `/api/tracks/${publicTrackId}/lyrics`;
  const externalWorkspace = await inspect(await call(`${externalLyrics}/workspace`, { session: member }), 200);
  assert.equal(externalWorkspace.status, 'missing');
  await inspect(await call(externalLyrics, { method: 'PUT', session: member, body: {
    lines: [{ time: 1, text: 'Shared before admission' }], expectedRevision: externalWorkspace.revision,
    recordingVersion: externalWorkspace.recordingVersion, etag: externalWorkspace.etag,
  } }), 200);
  const sharedLyrics = await inspect(await call(externalLyrics, { session: admin }), 200);
  assert.deepEqual(sharedLyrics.lines, [{ time: 1, text: 'Shared before admission' }]);
  assert.equal((await DB.prepare('SELECT cataloged_at FROM tracks WHERE id = ?').bind(publicTrackId).first()).cataloged_at, null);
  assert.equal((await DB.prepare('SELECT COUNT(*) AS total FROM member_play_events').first()).total, 0);
  const readSharedCatalog = async (path, session) => (await inspect(await call(path, { session }), 200)).tracks.map(track => track.id);
  for (const path of ['/api/tracks', '/api/tracks/random']) {
    assert.ok(!(await readSharedCatalog(path, admin)).includes(publicTrackId));
  }
  const admission = await inspect(await call('/api/account/play-events', { method: 'POST', session: member, body: {
    events: [{ eventId: 'admit-shared-fixture', trackId: publicTrackId, playedAt: Date.now() }],
  } }), 200);
  assert.deepEqual(admission.acceptedEventIds, ['admit-shared-fixture']);
  for (const path of ['/api/tracks', '/api/tracks/random']) {
    assert.ok((await readSharedCatalog(path, admin)).includes(publicTrackId));
  }
  assert.equal((await inspect(await call(externalLyrics, { session: admin }), 200)).etag, sharedLyrics.etag);
  await inspect(await toggle(false, reenabled.revision), 200);
  const { settings } = await inspect(await call('/api/admin/settings', { session: admin }), 200);
  const rename = { key: 'instance.name', value: 'Fixture Music', expectedRevision: settings['instance.name'].revision };
  await inspect(await call('/api/admin/settings', { method: 'PUT', session: member, body: rename }), 403);
  assert.equal((await inspect(await call('/api/admin/settings', { method: 'PUT', session: admin, body: rename }), 200)).value,
    'Fixture Music');
  await inspect(await call('/api/admin/settings', { method: 'PUT', session: admin, body: rename }), 409);

  const ownLibrary = await inspect(await call('/api/account/playlists', { session: admin }), 200);
  assert.equal(ownLibrary.playlists[0].kind, 'favorite');
  await inspect(await call(`/api/account/playlists/${ownLibrary.playlists[0].id}`, { session: member }), 404);
  const deviceHeaders = { 'X-FlareTune-Expected-Account': member.data.user.accountId, 'X-FlareTune-Offline-Device': '1' };
  const { offlineDeviceToken } = await inspect(await call('/api/auth/session', { session: member, headers: deviceHeaders }), 200);
  assert.match(offlineDeviceToken, /^[a-f0-9]{64}$/u);
  deviceHeaders['X-FlareTune-Offline-Device'] = offlineDeviceToken;
  assert.equal((await inspect(await call('/api/auth/session', { session: member, headers: deviceHeaders }), 200)).offlineDeviceToken,
    offlineDeviceToken);

  const filename = '0123456789abcdef.mp3';
  const bytes = new Uint8Array([73, 68, 51, 4, 5, 6, 7, 8, 9, 10]);
  const upload = (session, value = bytes) => call(`/api/admin/catalog/media/audio/${filename}`, {
    method: 'PUT', session, body: value, headers: {
      'Content-Type': 'audio/mpeg', 'X-FlareTune-Media-Size': String(value.length),
    },
  });
  await inspect(await upload(member), 403);
  assert.equal(await MEDIA_BUCKET.head(`media/audio/${filename}`), null);
  await inspect(await upload(admin, new Uint8Array(bytes.length)), 415);
  const uploaded = await inspect(await upload(admin), 201);
  await inspect(await upload(admin), 409);
  const created = await inspect(await call('/api/admin/catalog/tracks', {
    method: 'POST', session: admin, body: { clientRequestId: 'once', title: 'Fixture Song', mediaRef: uploaded.path },
  }), 201);
  const restarted = await inspect(await call('/api/admin/catalog/tracks', {
    method: 'POST', session: admin, body: { clientRequestId: 'once', title: 'Fixture Song', mediaRef: uploaded.path },
  }), 200);
  assert.equal(restarted.track.id, created.track.id);
  assert.equal(created.track.fileSize, bytes.length);
  const protocolMedia = await rest('stream', { headers: { Range: 'bytes=0-3' } }, { id: created.track.id });
  assert.equal(protocolMedia.status, 206);
  assert.deepEqual(new Uint8Array(await protocolMedia.arrayBuffer()), bytes.slice(0, 4));
  await DB.prepare("INSERT INTO instance_settings (key,value_json,revision,updated_at,updated_by) VALUES ('lyrics.ai',?,1,?,'test')")
    .bind(JSON.stringify({ onlineEnabled: false }), new Date().toISOString()).run();
  const lyricPath = `/api/tracks/${created.track.id}/lyrics`;
  await inspect(await call(lyricPath), 401);
  assert.equal((await inspect(await call(lyricPath, { session: member }), 200)).status, 'not_found');
  const lyricDate = new Date().toISOString();
  const lyricKey = `media/lyrics/${created.track.id}.json`;
  const textHash = 'a'.repeat(64);
  const lyricObject = await MEDIA_BUCKET.put(lyricKey, JSON.stringify({
    schemaVersion: 1, songId: created.track.id, status: 'ready', textHash,
    original: { source: 'manual', format: 'lrc', syncMode: 'line', lines: [{ time: 1, text: 'Fixture line' }] },
    translation: { source: 'manual', originalTextHash: textHash, lines: ['测试歌词'], language: 'zh', updatedAt: lyricDate },
    aiCompletion: null, offsetMs: 125, provenance: {}, updatedAt: lyricDate,
  }));
  await DB.prepare(`INSERT INTO lyric_records (track_id, recording_version, status, r2_key, r2_etag, updated_at)
    VALUES (?, ?, 'ready', ?, ?, ?)`).bind(created.track.id, created.track.recordingVersion, lyricKey, lyricObject.etag, lyricDate).run();
  const lyrics = await inspect(await call(lyricPath, { session: member }), 200);
  assert.equal(lyrics.status, 'ready');
  assert.deepEqual(lyrics.lines, [{ time: 1.125, text: 'Fixture line' }]);
  assert.deepEqual(lyrics.translation.lines, ['测试歌词']);
  assert.equal((await DB.prepare('SELECT updated_at FROM lyric_records WHERE track_id = ?').bind(created.track.id).first()).updated_at,
    lyricDate);
  await DB.prepare('UPDATE lyric_records SET r2_etag = ? WHERE track_id = ?').bind('other-etag', created.track.id).run();
  assert.equal((await inspect(await call(lyricPath, { session: member }), 503)).error, 'LYRICS_UNAVAILABLE');
  await MEDIA_BUCKET.delete(lyricKey);
  assert.equal((await inspect(await call(lyricPath, { session: member }), 503)).error, 'LYRICS_UNAVAILABLE');
  await DB.prepare('UPDATE lyric_records SET recording_version = ? WHERE track_id = ?').bind('stale', created.track.id).run();
  assert.equal((await inspect(await call(lyricPath, { session: member }), 200)).status, 'not_found');
  await inspect(await call('/api/admin/catalog/tracks', {
    method: 'POST', session: admin, body: { clientRequestId: 'once', title: 'Different title', mediaRef: uploaded.path },
  }), 409);
  const resolve = await inspect(await call('/api/tracks/resolve', {
    method: 'POST', session: member, body: { trackIds: [created.track.id, ...Array.from({ length: 150 }, (_, n) => `trk_loc_missing_${n}`)] },
  }), 200);
  assert.deepEqual(resolve.tracks.map(track => track.id), [created.track.id]);
  assert.equal((await inspect(await call('/api/tracks/search?q=fixture&type=tracks', { session: member }), 200))
    .tracks[0].id, created.track.id);
  const trackIds = [created.track.id];
  const createPlaylist = (body, session = member) => call('/api/account/playlists', { method: 'POST', session, body });
  const playlistBody = { name: 'Listening fixture', trackIds, idempotencyKey: 'playlist-once' };
  const playlistClaims = await Promise.all([createPlaylist(playlistBody), createPlaylist(playlistBody)]);
  const playlistCopies = await Promise.all(playlistClaims.map(response => inspect(response, response.status)));
  assert.deepEqual(playlistClaims.map(response => response.status).sort((a, b) => a - b), [200, 201]);
  const playlistId = playlistCopies[0].playlist.id;
  assert.equal(playlistCopies[1].playlist.id, playlistId);
  assert.deepEqual(playlistCopies[0].playlist.tracks.map(track => track.id), trackIds);
  await inspect(await createPlaylist({ ...playlistBody, name: 'Changed retry' }), 409);
  const playlistPath = `/api/account/playlists/${playlistId}`;
  const writePlaylist = (method, body, { session = member, items = true } = {}) =>
    call(playlistPath + (items ? '/items' : ''), { method, session, body });
  await inspect(await writePlaylist('DELETE', { expectedRevision: 1, trackIds }, { session: admin }), 404);
  assert.equal((await inspect(await writePlaylist('POST', { expectedRevision: 1, trackIds }), 200)).outcome, 'noop');
  await inspect(await writePlaylist('PUT', { expectedRevision: 1, trackIds: ['trk_loc_missing'] }), 404);
  const writes = await Promise.all([
    writePlaylist('DELETE', { expectedRevision: 1, trackIds }),
    writePlaylist('PATCH', { expectedRevision: 1, name: 'Changed elsewhere' }, { items: false }),
  ]);
  assert.deepEqual(writes.map(response => response.status).sort((a, b) => a - b), [200, 409]);
  const editedPlaylist = (await inspect(await call(playlistPath, { session: member }), 200)).playlist;
  assert.equal(editedPlaylist.revision, 2);
  assert.equal(editedPlaylist.songCount, editedPlaylist.tracks.length);
  assert.equal(editedPlaylist.tracks.length, editedPlaylist.name === playlistBody.name ? 0 : 1);
  const externalId = 'trk_yt_playlist_fixture';
  const now = new Date().toISOString();
  await DB.prepare(`INSERT INTO tracks (id, source, source_id, title, created_at, updated_at)
    VALUES (?, 'youtube', 'playlist_fixture', 'Fixture Song', ?, ?)`).bind(externalId, now, now).run();
  const mixed = { expectedRevision: 2, name: 'Mixed fixture', trackIds: [externalId, ...trackIds] };
  await inspect(await writePlaylist('PUT', mixed), 404);
  await DB.prepare('UPDATE tracks SET source_verified_at = ?, cataloged_at = ? WHERE id = ?').bind(now, now, externalId).run();
  await inspect(await createPlaylist({ name: 'Other account', trackIds: [externalId] }, admin), 201);
  const resolveExternal = session => call('/api/tracks/resolve', { method: 'POST', session, body: { trackIds: [externalId] } });
  assert.equal((await inspect(await resolveExternal(admin), 200)).tracks[0].availability.status, 'source_disabled');
  assert.equal((await inspect(await resolveExternal(member), 200)).tracks[0].availability.status, 'source_disabled');
  const mixedResult = (await inspect(await writePlaylist('PUT', mixed), 200)).playlist;
  assert.equal(mixedResult.name, mixed.name);
  assert.equal(mixedResult.revision, 3);
  assert.deepEqual(mixedResult.tracks.map(track => track.id), mixed.trackIds);
  assert.equal(mixedResult.tracks[0].availability.status, 'source_disabled');
  assert.equal(mixedResult.tracks[1].availability.status, 'available');
  const eventsPath = '/api/account/play-events';
  const events = [{ eventId: 'local-event-one', trackId: trackIds[0], playedAt: Date.now() - 100 },
    { eventId: 'external-event-one', trackId: externalId, playedAt: Date.now() - 50 }];
  const record = (checks, session = member) => call(eventsPath, { session, method: 'POST', body: { events: checks } });
  const receipts = await Promise.all([record(events), record(events)]);
  const stored = await Promise.all(receipts.map(async response => inspect(response, 200)));
  assert.deepEqual(stored.map(data => data.recorded).sort((a, b) => a - b), [0, 2]);
  assert.deepEqual(stored[0].acceptedEventIds, events.map(event => event.eventId));
  const conflictingEvent = { ...events[0], trackId: externalId };
  assert.deepEqual((await inspect(await record([conflictingEvent]), 200)).rejectedEventIds, [conflictingEvent.eventId]);
  assert.deepEqual((await inspect(await call(`${eventsPath}?view=summary`, { session: admin }), 200)), { tracks: [] });
  assert.deepEqual((await inspect(await record([events[1]], admin), 200)).acceptedEventIds, [events[1].eventId]);
  const counts = await inspect(await call(`${eventsPath}?days=7`, { session: member }), 200);
  assert.equal(counts.totalPlays, 3);
  assert.equal(counts.window.days, 7);
  assert.deepEqual(counts.playCounts, { [trackIds[0]]: 1, [externalId]: 1, [publicTrackId]: 1 });
  assert.equal(counts.tracks.find(track => track.id === externalId).availability.status, 'source_disabled');
  const adminCounts = await inspect(await call(eventsPath, { session: admin }), 200);
  assert.deepEqual(adminCounts.playCounts, { [externalId]: 1 });
  await inspect(await writePlaylist('DELETE', { expectedRevision: 3 }, { items: false }), 200);
  await inspect(await createPlaylist(playlistBody), 404);
  const url = created.track.mediaUrl;
  await inspect(await call(url), 401);
  await inspect(await call(url, { session: member, headers: { 'X-FlareTune-Expected-Account': admin.data.user.accountId } }), 409);
  const head = await call(url, { method: 'HEAD', session: member });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Length'), String(bytes.length));
  assert.equal(head.headers.get('ETag'), created.track.recordingVersion);
  const range = await call(url, {
    session: member, headers: { Range: 'bytes=2-4', 'If-Match': created.track.recordingVersion },
  });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('Content-Range'), 'bytes 2-4/10');
  assert.deepEqual(new Uint8Array(await range.arrayBuffer()), bytes.slice(2, 5));
  assert.equal(range.headers.get('Cache-Control'), 'private, no-store');
  const cover = await inspect(await call('/api/admin/catalog/media/cover/0123456789abcdef.jpg', {
    method: 'PUT', session: admin, body: new Uint8Array([255, 216, 255, 224]),
    headers: { 'Content-Type': 'image/jpeg', 'X-FlareTune-Media-Size': '4' },
  }), 201);
  const coverResponse = await call(cover.url, { session: member });
  assert.equal(coverResponse.status, 200);
  assert.deepEqual([...new Uint8Array(await coverResponse.arrayBuffer())], [255, 216, 255, 224]);
  await inspect(await call('/api/auth/logout', { method: 'POST', session: member }), 200);
  await inspect(await call(url, { session: member }), 401);
  assert.deepEqual((await inspect(await call('/api/auth/session', { headers: deviceHeaders }), 200)).offlineAccountState,
    { accountId: member.data.user.accountId, state: 'reauthenticate' });

  const renewed = await signIn(call, 'listener', memberPassword);
  const change = (currentPassword, newPassword) => call('/api/auth/change-password', {
    method: 'POST', session: renewed, body: { currentPassword, newPassword },
  });
  const wrongPassword = await change('wrong-current-password', 'replacement-password');
  assert.equal(wrongPassword.status, 401);
  assert.equal((await wrongPassword.json()).error, 'CURRENT_PASSWORD_INCORRECT');
  const reusedPassword = await change(memberPassword, memberPassword);
  assert.equal(reusedPassword.status, 400);
  assert.equal((await reusedPassword.json()).error, 'PASSWORD_REUSED');
  const resetPath = `/api/admin/accounts/${member.data.user.accountId}/reset-password`;
  await inspect(await call(resetPath, { method: 'POST', session: renewed, body: { temporaryPassword } }), 403);
  await inspect(await call(resetPath, { method: 'POST', session: admin, body: { temporaryPassword } }), 200);
  await inspect(await call(url, { session: renewed }), 401);
  assert.equal((await signIn(call, 'listener', temporaryPassword)).data.mustChangePassword, true);
});

test('unknown existing D1 content fails closed and is preserved', { timeout: 10_000 }, async t => {
  const worker = await runtime(t);
  const { DB } = await worker.getBindings('fresh-install');
  await DB.prepare('CREATE TABLE unrelated (value INTEGER NOT NULL)').run();
  await DB.prepare('INSERT INTO unrelated VALUES (42)').run();
  const call = client(worker);
  assert.equal((await inspect(await call('/api/instance/status'), 200)).state, 'recovery_required');
  await inspect(await call('/api/auth/verify-setup', { method: 'POST', body: { setupSecret } }), 503);
  assert.deepEqual(await DB.prepare('SELECT value FROM unrelated').first(), { value: 42 });
  assert.equal(await DB.prepare("SELECT name FROM sqlite_schema WHERE name = 'ft_instance'").first(), null);
});

test('the cloud D1 system table is allowed while similarly named user tables still block setup', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const db = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { first: () => statement.get(), bind: (...values) => ({ first: () => statement.get(...values) }) };
    },
    batch() { throw new Error('An inventory check must not write'); },
  };
  sqlite.exec('CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB)');
  assert.deepEqual(await readFreshInstance(db), { state: 'setup_required', schemaVersion: 0 });
  sqlite.exec('CREATE TABLE sqliteX_foreign (value TEXT)');
  assert.deepEqual(await readFreshInstance(db), { state: 'recovery_required', schemaVersion: null });
});

test('language browse routes expose the same track-language membership in all three lists', { timeout: 30_000 }, async t => {
  const worker = await runtime(t);
  const call = client(worker);
  const setup = await inspect(await call('/api/auth/verify-setup', { method: 'POST', body: { setupSecret } }), 200);
  await inspect(await call('/api/auth/setup', {
    method: 'POST', body: { proof: setup.proof, username: 'owner', password: adminPassword },
  }), 201);
  const admin = await signIn(call, 'owner', adminPassword);
  await inspect(await call('/api/admin/accounts', { method: 'POST', session: admin,
    body: { username: 'listener', temporaryPassword },
  }), 201);
  const limited = await signIn(call, 'listener', temporaryPassword);
  await inspect(await call('/api/auth/change-password', { method: 'POST', session: limited, body: { newPassword: memberPassword } }), 200);
  const member = await signIn(call, 'listener', memberPassword);
  const fixtures = [
    { title: 'English song', artist: 'Abe', album: 'Abe Album', language: 'en' },
    { title: '中文歌曲', artist: 'Mika', album: 'Mixed Album', language: 'zh' },
    { title: '粵語歌曲', artist: 'Mika', album: 'Mixed Album', language: 'yue' },
    { title: '第二首', artist: 'Zeta', album: 'Zeta Album', language: 'zh' },
    { title: 'Untagged song', artist: 'Unclassified' },
  ];
  for (const [index, fixture] of fixtures.entries()) {
    const filename = `${String(index).padStart(16, '0')}.mp3`;
    const audio = Uint8Array.from([73, 68, 51, 4, 5, 6, 7, 8, index]);
    const upload = await inspect(await call(`/api/admin/catalog/media/audio/${filename}`, {
      method: 'PUT', session: admin, body: audio, headers: {
        'Content-Type': 'audio/mpeg', 'X-FlareTune-Media-Size': String(audio.length),
      },
    }), 201);
    await inspect(await call('/api/admin/catalog/tracks', {
      method: 'POST', session: admin, body: { ...fixture, clientRequestId: `language-${index}`, mediaRef: upload.path },
    }), 201);
  }

  const profile = await inspect(await call('/api/account/profile', { method: 'PATCH', session: member,
    body: { displayName: 'Library Listener' } }), 200);
  assert.equal(profile.user.displayName, 'Library Listener');
  await inspect(await call('/api/account/ui-language', { method: 'PATCH', session: member, body: { uiLanguage: 'ja' } }), 200);
  const refreshed = await inspect(await call('/api/auth/session', { session: member }), 200);
  assert.equal(refreshed.user.displayName, 'Library Listener');
  assert.equal(refreshed.user.uiLanguage, 'ja');
  assert.notEqual((await inspect(await call('/api/auth/session', { session: admin }), 200)).user.uiLanguage, 'ja');
  const defaultCounts = await inspect(await call('/api/tracks?counts=language', { session: member }), 200);
  const completeCounts = await inspect(await call('/api/tracks?counts=language&includeUntagged=1', { session: member }), 200);
  assert.deepEqual(defaultCounts, { en: 1, zh: 2, yue: 1 });
  assert.deepEqual(completeCounts, { ...defaultCounts, untagged: 1 });

  const read = async (resource, language, cursor, limit = 1) => {
    const params = new URLSearchParams({ language, limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    return inspect(await call(`/api/${resource}?${params}`, { session: member }), 200);
  };
  const expected = [
    { resource: 'tracks', label: 'title', zh: ['中文歌曲', '第二首'], other: '粵語歌曲' },
    { resource: 'artists', label: 'name', zh: ['Mika', 'Zeta'], other: 'Mika' },
    { resource: 'albums', label: 'title', zh: ['Mixed Album', 'Zeta Album'], other: 'Mixed Album' },
  ];
  for (const { resource, label, zh, other } of expected) {
    const firstPage = await read(resource, 'zh');
    assert.equal(firstPage.total, 2);
    assert.ok(firstPage.nextCursor);
    const secondPage = await read(resource, 'zh', firstPage.nextCursor);
    assert.deepEqual([...firstPage[resource], ...secondPage[resource]].map(value => value[label]).sort(), zh.sort());
    assert.equal(secondPage.total, 2);
    assert.equal(secondPage.nextCursor, null);
    const otherPage = await read(resource, 'other');
    assert.deepEqual(otherPage[resource].map(value => value[label]), [other]);
    assert.equal(otherPage.total, 1);
    const all = await read(resource, 'all', null, 10);
    assert.ok(all[resource].length > firstPage.total);
  }

  const library = '/api/account/library';
  const shelf = '/api/account/playlist-shelf';
  const artist = (await read('artists', 'zh')).artists[0];
  const album = (await read('albums', 'zh')).albums[0];
  const artistRef = { kind: 'artist', id: artist.id };
  const albumRef = { kind: 'album', id: album.id, source: 'local' };
  const update = (body, path = library) => call(path, { method: 'PUT', session: member, body });
  const ids = data => data.items.map(item => item.id);
  const list = async session => inspect(await call(library, { session }), 200);
  await inspect(await call(library), 401);
  await inspect(await call(library, { session: member,
    headers: { 'X-FlareTune-Expected-Account': admin.data.user.accountId } }), 409);
  await inspect(await call(library, { method: 'PUT',
    session: { ...member, data: { ...member.data, csrfToken: 'incorrect' } },
    body: { action: 'add', item: albumRef } }), 403);
  const initial = await list(member);
  assert.equal(initial.items.length, 1);
  const favorite = initial.items[0];
  assert.equal(favorite.kind, 'playlist');
  const created = (await inspect(await call('/api/account/playlists', {
    method: 'POST', session: member, body: { name: 'Personal playlist' },
  }), 201)).playlist;
  await inspect(await update({ action: 'add', item: { ...albumRef, source: 'youtube' } }), 400);
  await inspect(await update({ action: 'add', item: { kind: 'artist', id: 'art_loc_missing' } }), 404);
  const writes = await Promise.all([artistRef, albumRef].map(async item => inspect(await update({ action: 'add', item }), 200)));
  assert.deepEqual(writes.map(data => data.revision).sort(), [1, 2]);
  const saved = await list(member);
  assert.deepEqual(new Set(ids(saved)), new Set([favorite.id, created.id, artist.id, album.id]));
  assert.equal(saved.items.find(item => item.id === artist.id).title, artist.name);
  assert.equal(saved.items.find(item => item.id === album.id).title, album.title);
  assert.deepEqual((await list(admin)).items.map(item => item.kind), ['playlist']);
  const refs = [albumRef, { kind: 'playlist', id: created.id }, artistRef, { kind: 'playlist', id: favorite.id }];
  await inspect(await update({ expectedRevision: 0, items: refs }), 409);
  const ordered = await inspect(await update({ expectedRevision: saved.revision, items: refs }), 200);
  assert.deepEqual(ids(ordered), refs.map(item => item.id));
  const projection = (await inspect(await call(shelf, { session: member }), 200)).shelf;
  assert.deepEqual(ids(projection), [created.id, favorite.id]);
  await inspect(await update({ expectedRevision: projection.revision, items: [...projection.items].reverse() }, shelf), 200);
  const projected = await list(member);
  assert.deepEqual(ids(projected), [album.id, favorite.id, artist.id, created.id]);
  const removed = await inspect(await update({ action: 'remove', item: artistRef }), 200);
  assert.deepEqual(ids(removed), [album.id, favorite.id, created.id]);
  assert.deepEqual(await inspect(await update({ action: 'remove', item: artistRef }), 200), removed);
  assert.deepEqual(await list(member), removed);
});
