import * as musicSources from '../services/musicSources.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';
import { libraryEntityReference } from '../personalLibrary.js';

const nodes=tree=>tree&&typeof tree==='object'?[tree,...(tree.props?.children||[]).flat(Infinity).flatMap(nodes)]:[];
const text=node=>typeof node==='string'?node:(node?.props?.children||[]).flat(Infinity).map(text).join('');
const ytSong={id:'yt:QBtVFL0Qefs',source:'youtube',title:'Same',artist:'Artist',audio_url:'/media/youtube/audio/QBtVFL0Qefs'};

test('YouTube menus allow account actions, and only admitted songs expose catalog edits', () => {
  const calls=[];
  const fixture=createBackgroundModuleHarness({file:new URL('./catalog/SongActionsMenu.jsx',import.meta.url),
    modules:{
      '../../i18n/index.js':{t:value=>value},
      'lucide-react':{Copy:'icon',Disc3:'icon',FolderPlus:'icon',ListEnd:'icon',ListPlus:'icon',Pencil:'icon',Puzzle:'icon',Star:'icon',Trash2:'icon',UserRound:'icon'},
      '../../store/useUIStore.js':{useUIStore:Object.assign(selector=>selector({authSession:{user:{role:'admin'}},openQuickSongEdit:song=>calls.push(song)}),{getState:()=>({openArtistDrawer(){}})}),showToast(){}},
      '../../services/playerActions.js':{enqueueWithFeedback:()=>calls.push('enqueue')},
      '../../utils/navigation.js':{formatPath:()=>'/album/a',syncBrowserHistory(){}},
      '../../utils.js':{isPlayableSong:()=>true,localizeUnknownArtist:v=>v||'',localizeUnknownTitle:v=>v||''},
      './FloatingTrackMenu.jsx':{default:'menu',TrackMenuGroup:'submenu'},
      './SongInfoMenuItems.jsx':'song-info',
      '../../hooks/usePluginMenu.js':{usePluginMenu:()=>({entries:[],selection:null})},
      '../PluginActionDialog.jsx':'dialog',
    },globals:{window:{addEventListener(){},removeEventListener(){}}},
  });
  const props={song:ytSong,anchorRef:{current:{focus(){}}},onClose(){},onToggleLiked:()=>calls.push('favorite'),
    onInsertNext:()=>calls.push('next'),onAddToPlaylist:()=>calls.push('playlist')};
  let menu=fixture.render(props);
  const buttons=nodes(menu).filter(node=>node.type==='button');
  assert.deepEqual(buttons.map(text),['加入收藏','插播到下一首','加入播放队列','加入歌单']);
  const info = nodes(menu).find(node => node.type === 'submenu');
  assert.equal(info.props.label, '歌曲信息');
  const songInfoNode = nodes(info).find(node => node.type === 'song-info');
  assert.equal(songInfoNode.props.song.id, ytSong.id);
  assert.equal(songInfoNode.props.onEditSongInfo, undefined);
  buttons[1].props.onClick({stopPropagation(){}});
  assert.deepEqual(calls,['next']);
  const admitted = { ...ytSong, id:'trk_youtube_QBtVFL0Qefs', cataloged:true };
  menu=fixture.render({...props,song:admitted});
  nodes(menu).find(node => node.type === 'song-info').props.onEditSongInfo();
  assert.equal(calls.at(-1), admitted);
  menu=fixture.render({...props,song:{...admitted,cataloged:false}});
  assert.equal(nodes(menu).find(node => node.type === 'song-info').props.onEditSongInfo, undefined);
  menu=fixture.render({...props,song:{id:'local',title:'Same'}});
  const labels=nodes(menu).filter(node=>node.type==='button').map(text);
  assert.equal(labels.includes('加入收藏'),true);
  assert.equal(labels.includes('加入歌单'),true);
  assert.equal(typeof nodes(menu).find(node => node.type === 'song-info').props.onEditSongInfo, 'function');
  fixture.unmount();
});

function artistFixture() {
  const requests=[],lookups=[],catalogCalls=[],navigations=[],replacements=[];
  const useUIStore = Object.assign(selector => selector({ authSession: { authenticated: true, user: { accountId: 'member-a' } } }), {
    getState: () => ({ openArtistDrawer: artist => navigations.push({ ...artist }) }),
  });
  const fixture=createBackgroundModuleHarness({file:new URL('./ArtistDetailView.jsx',import.meta.url),
    modules:{
      '../services/musicSources.js':musicSources,
      '../i18n/index.js':{t:value=>value},
      'lucide-react':{CheckSquare:'icon',FolderPlus:'icon',Play:'icon',Pause:'icon',ListPlus:'icon',Shuffle:'icon'},
      './LazyImage.jsx':'image','./TrackRow.jsx':'track','./catalog/SongColumnShelf.jsx':'shelf',
      './catalog/AlbumPreviewGrid.jsx':'albums','./catalog/CatalogSkeleton.jsx':'skeleton',
      './catalog/CatalogReadState.jsx':'read-state',
      './catalog/BatchSongBar.jsx':'batch-bar','./ArtistPhotoMenu.jsx':'artist-photo-menu',
      './ArtistSourceFilterButton.jsx':'source-filter','./catalog/InfiniteSongLoader.jsx':'infinite-loader',
      './catalog/SectionHeading.jsx':'heading','./PageBackButton.jsx':'back',
      '../personalLibrary.js': { libraryEntityReference },
      '../utils.js':{hydrateSong:song=>song,isPlayableSong:()=>true},
      '../services/playerActions.js':{enqueueWithFeedback(){},playShuffledWithFeedback(){}},
      '../store/useUIStore.js':{showToast(){},useUIStore},
      '../store/usePlayerStore.js':{usePlayerStore:Object.assign(select=>select({}),{getState:()=>({appendSongs:songs=>songs.length})})},
      '../services/catalogRead.js':{
        readArtist:(key,options)=>new Promise(resolve=>requests.push({key,options,resolve})),
        resolveArtistByName:(name,options)=>new Promise(resolve=>lookups.push({name,options,resolve})),
      },
      '../hooks/useCatalogPage.js':{useCatalogPage:(type,options)=>{catalogCalls.push({type,options});return {items:[],status:'idle',hasMore:false};}},
      '../hooks/usePrivateMediaSource.js':{usePrivateMediaImage:src=>({url:src,onError(){}})},
      '../utils/navigation.js':{formatPath:route=>JSON.stringify(route),returnToParentRoute:()=>'',
        syncBrowserHistory:(url,options)=>replacements.push({route:JSON.parse(url),options:{ ...options }})},
    },globals:{AbortController,URLSearchParams,window:{addEventListener(){},removeEventListener(){},scrollY:0}},
  });
  return {...fixture,requests,lookups,catalogCalls,navigations,replacements};
}

test('YouTube artist deep links load their browse identity and render upstream name, songs and albums', async () => {
  const fixture=artistFixture();
  const props={artist:{id:'yt:artist:UCone',name:'yt:artist:UCone',source:'youtube'},onPlaySong(){},onBack(){}};
  fixture.render(props);
  assert.equal(fixture.requests[0].key,'yt:artist:UCone');
  assert.equal(fixture.requests[0].options.visit, true);
  assert.equal(fixture.catalogCalls[0].options.enabled,false);
  fixture.requests[0].resolve({name:'Actual Artist',songs:[ytSong],albums:[{id:'yt:album:MPREb_a',title:'Album'}],coverUrl:'/media/youtube/image?url=x',hasMore:false,total:1});
  await flushBackgroundAsync();
  const view=fixture.render();
  assert.match(text(view),/Actual Artist/);
  assert.equal(nodes(view).find(node=>node.type==='track').props.song.id,ytSong.id);
  assert.equal(nodes(view).find(node=>node.type==='track').props.preferAlbum,true);
  assert.equal(nodes(view).find(node=>node.type==='albums').props.albums[0].id,'yt:album:MPREb_a');
  assert.equal(fixture.requests.length, 1, 'YT avatar does not query extra artist data');
  fixture.unmount();
});

test('a cold legacy artist URL resolves once and keeps the current tab on the stable route', async () => {
  const fixture=artistFixture();
  const resolved={id:'art_youtube_UCjay',name:'Jay Chou',source:'youtube'};
  fixture.render({artist:{name:'Jay Chou',view:'songs'}});
  assert.equal(fixture.lookups[0].name,'Jay Chou');
  assert.equal(fixture.lookups[0].options.source,undefined);
  assert.equal(fixture.requests.length,0);
  fixture.lookups[0].resolve(resolved);
  await flushBackgroundAsync();
  fixture.render();
  assert.deepEqual(fixture.navigations,[{...resolved,view:'songs'}]);
  assert.deepEqual(fixture.replacements,[{route:{type:'artist',...resolved,view:'songs'},options:{replace:true}}]);
  assert.equal(fixture.requests[0].key,resolved.id);
  assert.equal(fixture.requests[0].options.visit, true);
  fixture.requests[0].resolve({name:'周杰伦',songs:[ytSong],albums:[],hasMore:false,total:1});
  await flushBackgroundAsync();
  const track=nodes(fixture.render()).find(node=>node.type==='track');
  assert.equal(track.props.song.id,ytSong.id);
  assert.equal(track.props.variant,'detail');
  assert.equal(track.props.index,0);
  fixture.unmount();
});

test('an unresolved artist shows retry and search without presenting an empty collection', async () => {
  const fixture=artistFixture();
  fixture.render({artist:{name:'Same Artist',source:'youtube',view:'albums'}});
  assert.equal(fixture.lookups[0].options.source,'youtube');
  fixture.lookups[0].resolve(null);
  await flushBackgroundAsync();
  const view=fixture.render();
  const alert=nodes(view).find(node=>node.props?.role==='alert');
  const buttons=nodes(alert).filter(node=>node.type==='button');
  assert.deepEqual(buttons.map(text),['重试','搜索']);
  assert.doesNotMatch(text(view),/暂无/);
  buttons[0].props.onClick();
  fixture.render();
  assert.equal(fixture.lookups.length,2);
  assert.equal(fixture.lookups[1].options.source,'youtube');
  assert.equal(fixture.replacements.length,0);
  fixture.unmount();
});

test('a late YouTube artist response cannot overwrite the next artist page', async () => {
  const fixture=artistFixture();
  fixture.render({artist:{id:'yt:artist:UCold',name:'Old',source:'youtube'}});
  fixture.render({artist:{id:'yt:artist:UCnew',name:'New',source:'youtube'}});
  fixture.requests[1].resolve({name:'Newest Artist',songs:[{...ytSong,title:'Newest'}],albums:[],hasMore:false,total:1});
  await flushBackgroundAsync(); fixture.render();
  fixture.requests[0].resolve({name:'Wrong Artist',songs:[{...ytSong,title:'Wrong'}],albums:[],hasMore:false,total:1});
  await flushBackgroundAsync(); const view=fixture.render();
  assert.match(text(view),/Newest Artist/); assert.doesNotMatch(text(view),/Wrong Artist/);
  assert.equal(nodes(view).find(node=>node.type==='track').props.song.title,'Newest');
  fixture.unmount();
});


test('source disconnect retires the visible YouTube artist data and prevents old responses from restoring it', async () => {
  const fixture=artistFixture();
  fixture.render({artist:{id:'art_youtube_UCbinding',name:'Artist',source:'youtube'}});
  fixture.requests[0].resolve({name:'Bound Artist',songs:[ytSong],albums:[],hasMore:false,total:1});
  await flushBackgroundAsync();assert.equal(nodes(fixture.render()).filter(node=>node.type==='track').length,1);
  musicSources.notifyMusicSourcesChanged();
  const view=fixture.render();
  assert.equal(nodes(view).filter(node=>node.type==='track').length,0);
  const pinMenu = nodes(view).find(node => node.type === 'artist-photo-menu');
  assert.deepEqual(pinMenu.props.libraryRef, { kind: 'artist', id: 'art_youtube_UCbinding', source: 'youtube' });
  assert.equal(pinMenu.props.canManagePhotos, false);
  assert.equal(fixture.requests.length,2);
  fixture.requests[1].resolve({name:'Disconnected',songs:[],albums:[],hasMore:false,total:0});
  await flushBackgroundAsync();assert.equal(nodes(fixture.render()).filter(node=>node.type==='track').length,0);
  fixture.unmount();
});

test('a merged member page reads its cover and photo attribution from the canonical group profile', async () => {
  const GROUP = 'art_grp_123e4567-e89b-42d3-a456-426614174000';
  const fixture = artistFixture();
  const member = { id: 'art_youtube_UCalias', name: 'Alias', source: 'youtube' };
  const primary = { id: 'art_loc_primary', name: 'Artist', source: 'local' };
  fixture.render({ artist: member });
  fixture.requests[0].resolve({ ...member, name: primary.name, canonicalArtistId: GROUP, canonicalSource: null,
    merged: true, aliases: [], sources: ['local', 'youtube'], members: [primary, member],
    songs: [], albums: [], coverUrl: '/media/artist-photos/' + GROUP + '?v=1',
    photo: { url: '/media/artist-photos/' + GROUP + '?v=1', source: 'upload' } });
  await flushBackgroundAsync();
  const tree = fixture.render();
  const menu = nodes(tree).find(node => node.type === 'artist-photo-menu');
  assert.equal(menu.props.artist.id, GROUP);
  assert.equal(menu.props.canManagePhotos, true);
  assert.equal(menu.props.group.id, GROUP);
  fixture.unmount();
});

test('merged artist details keep available songs and retry the unavailable source', async () => {
  const fixture = artistFixture();
  const artist = { id: 'art_loc_primary', name: 'Artist', source: 'local' };
  const song = { id: 'trk_loc_playable', title: 'Available song', source: 'local' };
  fixture.render({ artist });
  fixture.requests[0].resolve({ ...artist, songs: [song], albums: [],
    sourceWarnings: [{ source: 'youtube', code: 'SOURCE_UNAVAILABLE' }] });
  await flushBackgroundAsync();
  const tree = fixture.render();
  assert.equal(nodes(tree).find(node => node.type === 'track').props.song.id, song.id);
  const notice = nodes(tree).find(node => node.props?.role === 'status' && text(node).includes('部分音源暂不可用。'));
  nodes(notice).find(node => node.type === 'button').props.onClick();
  const retrying = fixture.render();
  assert.equal(fixture.requests.length, 2);
  assert.equal(nodes(retrying).find(node => node.type === 'track').props.song.id, song.id);
  fixture.requests[1].resolve({ ...artist, songs: [song], albums: [] });
  await flushBackgroundAsync();
  assert.doesNotMatch(text(fixture.render()), /部分音源暂不可用/);
  fixture.unmount();
});

test('an old source artist URL is replaced in place by its canonical group and reuses the first response', async () => {
  const GROUP = 'art_grp_123e4567-e89b-42d3-a456-426614174000';
  const fixture = artistFixture();
  const primary = { id: 'art_loc_jay', name: '周杰伦', source: 'local' };
  const old = { id: 'art_youtube_UCold', name: 'Jay Chou', source: 'youtube' };
  const groupData = { ...old, name: primary.name, canonicalArtistId: GROUP, canonicalSource: null, merged: true,
    aliases: [], sources: ['local', 'youtube'], members: [primary, old],
    songs: [ytSong], albums: [], hasMore: false, total: 1 };
  fixture.render({ artist: { ...old, view: 'songs' } });
  fixture.requests[0].resolve(groupData);
  await flushBackgroundAsync();
  assert.deepEqual(fixture.navigations, [{ id: GROUP, name: primary.name, source: null, view: 'songs' }]);
  assert.deepEqual(fixture.replacements, [{ route: { type: 'artist', id: GROUP, name: primary.name, source: null, view: 'songs' }, options: { replace: true } }]);
  const page = fixture.render({ artist: fixture.navigations[0] });
  assert.equal(fixture.requests.length, 1);
  assert.equal(nodes(page).find(node => node.type === 'track').props.song.id, ytSong.id);
  assert.deepEqual(JSON.parse(JSON.stringify(nodes(page).find(node => node.type === 'artist-photo-menu').props.libraryRef)),
    { kind: 'artist', source: null, id: GROUP });
  fixture.unmount();
});

test('merged artist initializes and preserves sourceFilter across canonical redirect while honoring manual switching', async () => {
  const GROUP = 'art_grp_123e4567-e89b-42d3-a456-426614174000';
  const fixture = artistFixture();
  const primary = { id: 'art_loc_jay', name: '周杰伦', source: 'local' };
  const kugouAlias = { id: 'art_kugou_99', name: '周杰伦', source: 'kugou' };
  const localSong = { id: 'trk_loc_1', source: 'local', title: 'Local Song', artist: '周杰伦' };
  const kugouSong = { id: 'trk_kugou_1', source: 'kugou', title: 'KuGou Song', artist: '周杰伦' };
  const groupData = {
    ...kugouAlias, name: primary.name, canonicalArtistId: GROUP, canonicalSource: null, merged: true,
    aliases: [], sources: ['local', 'kugou'], members: [primary, kugouAlias],
    songs: [localSong, kugouSong], albums: [], hasMore: false, total: 2,
  };

  fixture.render({ artist: { ...kugouAlias, sourceFilter: 'kugou' } });
  fixture.requests[0].resolve(groupData);
  await flushBackgroundAsync();

  assert.deepEqual(fixture.navigations, [{ id: GROUP, name: primary.name, source: null, view: 'overview', sourceFilter: 'kugou' }]);
  assert.deepEqual(fixture.replacements, [{ route: { type: 'artist', id: GROUP, name: primary.name, source: null, view: 'overview', sourceFilter: 'kugou' }, options: { replace: true } }]);

  let page = fixture.render({ artist: fixture.navigations[0] });
  let filterButton = nodes(page).find(node => node.type === 'source-filter');
  assert.equal(filterButton.props.value, 'kugou');
  assert.equal(fixture.requests.length, 2);
  assert.equal(fixture.requests[1].options.source, 'kugou');
  fixture.requests[1].resolve({ ...groupData, songs: [kugouSong], total: 1 });
  await flushBackgroundAsync();
  page = fixture.render();
  assert.deepEqual(nodes(page).filter(node => node.type === 'track').map(node => node.props.song.id), ['trk_kugou_1']);

  // User manually switches to 'all' inside the group view and the server returns both sources.
  filterButton = nodes(page).find(node => node.type === 'source-filter');
  filterButton.props.onChange('all');
  page = fixture.render();
  assert.equal(nodes(page).find(node => node.type === 'source-filter').props.value, 'all');
  assert.equal(fixture.requests.length, 3);
  fixture.requests[2].resolve({ ...groupData, songs: [localSong, kugouSong] });
  await flushBackgroundAsync();
  page = fixture.render();
  assert.deepEqual(nodes(page).filter(node => node.type === 'track').map(node => node.props.song.id), ['trk_loc_1', 'trk_kugou_1']);
  fixture.unmount();
});
