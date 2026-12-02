import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccountPlaylistStore } from './accountPlaylists.js';
import { notifyMusicSourcesChanged } from './services/musicSources.js';
import { hydrateSong } from './utils.js';

const yt={id:'trk_yt_publicfixture',source:'youtube',title:'YT song',artist:'A',
  mediaUrl:'/media/tracks/trk_yt_publicfixture',coverUrl:'/media/covers/youtube.jpg',availability:{status:'available'},
  artists:[{id:'art_yt_fixture',name:'A'}],albumId:'alb_yt_fixture'};
const local={id:'trk_loc_local',title:'Local',mediaUrl:'/media/tracks/trk_loc_local',availability:{status:'available'}};
const json=data=>Response.json({ok:true,data});

test('mixed personal playlist transport uses ids and retains readable/removable YT snapshots after disconnect', async () => {
  const writes=[];
  let detail={id:'p1',kind:'regular',name:'Mixed',revision:1,tracks:[],songCount:0};
  const catalog=new Map([[local.id,local],[yt.id,yt]]);
  const store=createAccountPlaylistStore({apiBase:'',fetchImpl:async (url,init)=>{
    if(init.method==='POST') {
      const body=JSON.parse(init.body);writes.push({method:'POST',body});
      assert.deepEqual(Object.keys(body).sort(),['expectedRevision','trackIds']);
      assert.deepEqual(body.trackIds,[local.id,yt.id]);
      detail={...detail,tracks:body.trackIds.map(id=>catalog.get(id)),songCount:body.trackIds.length,revision:detail.revision+1};
      return json({outcome:'applied',playlist:detail,addedTrackIds:body.trackIds,noopTrackIds:[]});
    }
    if(init.method==='PUT') {
      const body=JSON.parse(init.body);writes.push({method:'PUT',body});
      assert.deepEqual(Object.keys(body).sort(),['expectedRevision','trackIds']);
      detail={...detail,tracks:body.trackIds.map(id=>catalog.get(id)),songCount:body.trackIds.length,revision:detail.revision+1};
      return json({playlist:detail});
    }
    if(init.method==='DELETE') {
      writes.push({method:'DELETE',url,body:JSON.parse(init.body)});
      const [id] = JSON.parse(init.body).trackIds;
      detail={...detail,tracks:detail.tracks.filter(song=>song.id!==id),songCount:detail.songCount-1,revision:detail.revision+1};
      return json({playlist:detail});
    }
    if(url==='/api/account/playlists') return json({playlists:[{...detail,tracks:undefined}]});
    if(url==='/api/account/playlists/p1') return json({playlist:detail});
    throw new Error('Unexpected transport '+url);
  }});
  store.getState().setSubject('A');await store.getState().refreshLists();await store.getState().loadDetail('p1');
  await store.getState().addSongs([{playlistId:'p1',expectedRevision:1}],[local.id,yt.id]);
  const saved=store.getState().details.p1;
  assert.equal(saved.songCount,2);assert.equal(store.getState().playlists[0].songCount,2);
  const restored=hydrateSong(saved.songs[1]);
  assert.equal(restored.source,'youtube');assert.equal(restored.artists[0].id,'art_yt_fixture');
  assert.equal(restored.albumId,yt.albumId);assert.equal(restored.audio_url,yt.mediaUrl);assert.equal(restored.cover_url,yt.coverUrl);
  notifyMusicSourcesChanged();
  assert.equal(store.getState().details.p1.songs.length,2);
  await store.getState().reorderSongs('p1',[yt.id,local.id],saved.revision);
  assert.deepEqual(store.getState().details.p1.songs.map(song=>song.id),[yt.id,local.id]);
  await store.getState().removeSong('p1',yt.id,store.getState().details.p1.revision);
  assert.deepEqual(store.getState().details.p1.songs.map(song=>song.id),[local.id]);
  assert.equal(store.getState().playlists[0].songCount,1);
  assert.equal(writes.at(-1).url,'/api/account/playlists/p1/items');
  assert.deepEqual(writes.at(-1).body.trackIds,[yt.id]);
  store.getState().setSubject('B');assert.deepEqual(store.getState().details,{});
});
