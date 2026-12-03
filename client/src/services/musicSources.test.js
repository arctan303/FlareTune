import assert from 'node:assert/strict';
import test from 'node:test';
import { getMusicSourcesRevision, notifyMusicSourcesChanged, subscribeMusicSources } from './musicSources.js';
import { readCatalog, readAlbum, peekCachedAlbum } from './catalogRead.js';

test('source invalidation notifies current subscribers without retaining data or firing retired subscribers', () => {
  const seen=[],start=getMusicSourcesRevision();
  const unsubscribe=subscribeMusicSources(value=>seen.push(value));
  notifyMusicSourcesChanged(); assert.deepEqual(seen,[start+1]);
  unsubscribe(); notifyMusicSourcesChanged(); assert.deepEqual(seen,[start+1]);
});

test('source invalidation carries optional plugin identity without changing the legacy revision argument', () => {
  const seen=[],start=getMusicSourcesRevision();
  const stop=subscribeMusicSources((value,pluginId)=>seen.push([value,pluginId]));
  notifyMusicSourcesChanged('first-source');
  notifyMusicSourcesChanged('second-source');
  notifyMusicSourcesChanged();
  assert.deepEqual(seen,[[start+1,'first-source'],[start+2,'second-source'],[start+3,undefined]]);
  stop();
});

test('an old mixed search response cannot reintroduce YouTube after a source change', async () => {
  const before=globalThis.fetch;let reply;
  globalThis.fetch=()=>new Promise(resolve=>{reply=resolve;});
  try {
    const request=readCatalog('songs',{query:'Same'});
    notifyMusicSourcesChanged();
    reply(Response.json({ ok: true, data: { tracks: [{ id: 'trk_youtube_QBtVFL0Qefs', mediaUrl: '/media/tracks/trk_youtube_QBtVFL0Qefs' }] } }));
    await assert.rejects(request,{name:'AbortError'});
  } finally {globalThis.fetch=before;}
});

test('expired source responses do not refill the YouTube album cache while local album reads remain valid', async () => {
  const before=globalThis.fetch;let reply;
  globalThis.fetch=()=>new Promise(resolve=>{reply=resolve;});
  try {
    const id='alb_youtube_MPREb_revisiontest';
    const yt=readAlbum(id);notifyMusicSourcesChanged();
    reply(Response.json({ ok: true, data: { id, title: 'Old YT album', tracks: [] } }));
    await assert.rejects(yt,{name:'AbortError'});assert.equal(peekCachedAlbum(id),null);
    const localId = 'alb_loc_revisiontest';
    const local=readAlbum(localId);notifyMusicSourcesChanged();
    reply(Response.json({ ok: true, data: { id: localId, title: 'Local album', tracks: [] } }));
    assert.equal((await local).title,'Local album');
    assert.equal(peekCachedAlbum(localId)?.title, 'Local album');
  } finally {globalThis.fetch=before;}
});
