import assert from 'node:assert/strict';
import test from 'node:test';
import { readCatalog, readArtist, readAlbum, resolveArtistByName } from './catalogRead.js';

test('existing catalog transport preserves mixed source identity, server pagination and warnings', async () => {
  const original=globalThis.fetch, requests=[];
  const warnings=[{source:'youtube',code:'unavailable'}];
  globalThis.fetch=async (url,options)=>{
    requests.push({url,options});
    return Response.json({ok:true,data:{tracks:[
      {id:'trk_loc_local',title:'Same',mediaUrl:'/media/tracks/trk_loc_local',availability:{status:'available'}},
      {id:'trk_youtube_QBtVFL0Qefs',title:'Same',source:'youtube',mediaUrl:'/media/tracks/trk_youtube_QBtVFL0Qefs',availability:{status:'available'}},
    ],nextCursor:'source-page-2',sourceWarnings:warnings}});
  };
  try {
    const page=await readCatalog('songs',{query:'Same',cursor:'source-page-1',limit:20});
    assert.equal(page.items.length,2);
    assert.equal(page.items[1].audio_url,'/media/tracks/trk_youtube_QBtVFL0Qefs');
    assert.equal(page.nextCursor,'source-page-2'); assert.equal(page.hasMore,true);
    assert.deepEqual(page.sourceWarnings,warnings);
    assert.match(requests[0].url,/cursor=source-page-1/);
    assert.equal(requests[0].options.credentials,'include');
  } finally { globalThis.fetch=original; }
});

test('existing detail transport encodes YouTube ids without treating them as local numeric ids', async () => {
  const original=globalThis.fetch, requests=[];
  globalThis.fetch=async url=>{
    requests.push(url);
    return Response.json({ok:true,data:{name:'Artist',title:'Album',tracks:[],albums:[{id:'alb_youtube_MPREb_a'}]}});
  };
  try {
    const artist=await readArtist('yt:artist:UCtest');
    assert.equal(artist.albums[0].id,'alb_youtube_MPREb_a');
    await readAlbum('alb_youtube_MPREb_test');
    assert.match(requests[0],/artists\/art_youtube_UCtest/);
    assert.match(requests[1],/albums\/alb_youtube_MPREb_test/);
  } finally { globalThis.fetch=original; }
});

test('artist artwork visit opt-in applies only to a first page with a stable identity', async () => {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async url => {
    requests.push(new URL(url, 'https://tune.example'));
    return Response.json({ ok: true, data: { tracks: [] } });
  };
  try {
    await readArtist('art_loc_phoenix', { visit: true });
    await readArtist('yt:artist:UCphoenix', { visit: true });
    await readArtist('art_loc_phoenix', { cursor: 'next', visit: true });
    await readArtist('art_youtube_UCphoenix', { limit: 1 });
    await readArtist('凤凰传奇', { visit: true });
    assert.deepEqual(requests.map(url => url.searchParams.get('visit')), ['1', '1', null, null, null]);
    assert.equal(requests[1].pathname, '/api/artists/art_youtube_UCphoenix');
    assert.equal(requests[2].searchParams.get('cursor'), 'next');
  } finally { globalThis.fetch = original; }
});

test('legacy name lookup uses exact Unicode-normalized matches and respects the original source', async () => {
  const original = globalThis.fetch;
  const requests = [];
  const jay = { id: 'art_youtube_UCjay', source: 'youtube', name: 'Jay Chou' };
  const other = { id: 'art_loc_jayfan', source: 'local', name: 'Jay Chou Fan' };
  globalThis.fetch = async url => {
    requests.push(new URL(url, 'https://tune.example'));
    return Response.json({ ok: true, data: { artists: [other, jay], nextCursor: null } });
  };
  try {
    assert.deepEqual(await resolveArtistByName('  Ｊａｙ　Ｃｈｏｕ  '), jay);
    assert.deepEqual(await resolveArtistByName('Jay Chou', { source: 'youtube' }), jay);
    assert.equal(requests[0].searchParams.get('source'), null);
    assert.equal(requests[1].searchParams.get('source'), 'youtube');
  } finally { globalThis.fetch = original; }
});

test('a later same-named artist or an unavailable source prevents guessing a legacy artist identity', async () => {
  const original = globalThis.fetch;
  const requests = [];
  let unavailable = false;
  globalThis.fetch = async url => {
    const cursor = new URL(url, 'https://tune.example').searchParams.get('cursor');
    requests.push(cursor);
    const item = cursor ? { id: 'art_loc_same', source: 'local', name: 'Same Artist' }
      : { id: 'art_youtube_UCsame', source: 'youtube', name: 'Same Artist' };
    return Response.json({ ok: true, data: { artists: [item], nextCursor: cursor ? null : 'next',
      sourceWarnings: unavailable ? [{ source: 'youtube', code: 'unavailable' }] : [] } });
  };
  try {
    assert.equal(await resolveArtistByName('Same Artist'), null);
    assert.deepEqual(requests, [null, 'next']);
    unavailable = true;
    await assert.rejects(resolveArtistByName('Same Artist'), /all requested sources/u);
  } finally { globalThis.fetch = original; }
});
