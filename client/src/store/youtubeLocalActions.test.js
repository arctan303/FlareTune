import assert from 'node:assert/strict';
import test from 'node:test';
import { useUIStore } from './playStatsTestSupport.js';

test('imperative editing requires an admin and an admitted track even when playlist references are allowed', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const before=useUIStore.getState();
  useUIStore.setState({authSession:{authenticated:true,user:{accountId:'A',role:'admin'}},
    quickSongEditId:null,isAddToPlaylistOpen:false,addToPlaylistSongs:[]});
  try {
    assert.equal(useUIStore.getState().openQuickSongEdit('yt:QBtVFL0Qefs'),false);
    assert.equal(useUIStore.getState().quickSongEditId,null);
    assert.equal(useUIStore.getState().openAddToPlaylist([{id:'local'},{id:'yt:QBtVFL0Qefs',source:'youtube'}]),true);
    assert.equal(useUIStore.getState().isAddToPlaylistOpen,true);
    assert.deepEqual(useUIStore.getState().addToPlaylistSongs.map(song=>song.id),['local','yt:QBtVFL0Qefs']);
    assert.equal(useUIStore.getState().openQuickSongEdit('local'),true);
    assert.equal(useUIStore.getState().quickSongEditId,'local');
    assert.equal(useUIStore.getState().openAddToPlaylist({id:'local'}),true);
    assert.equal(useUIStore.getState().addToPlaylistSongs[0].id,'local');
    const song = { id:'trk_youtube_QBtVFL0Qefs', source:'youtube', cataloged:true };
    assert.equal(useUIStore.getState().openQuickSongEdit(song.id),false);
    assert.equal(useUIStore.getState().openQuickSongEdit({ ...song, cataloged:false }),false);
    assert.equal(useUIStore.getState().openQuickSongEdit(song),true);
    assert.equal(useUIStore.getState().quickSongEditId,song.id);
    useUIStore.setState({authSession:{authenticated:true,user:{accountId:'A',role:'member'}}});
    assert.equal(useUIStore.getState().openQuickSongEdit(song),false);
  } finally { useUIStore.setState(before); }
});
