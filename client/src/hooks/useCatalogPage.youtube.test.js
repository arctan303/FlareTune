import * as musicSources from '../services/musicSources.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';
const useUIStore = select => select({ authSession: { authenticated: true, user: { accountId: 'browser-member' } } });

test('artist pagination deduplicates a repeated stable ID without grouping a separate same-name artist', async () => {
  const ids = ['art_loc_jay', 'art_youtube_UCother'];
  const requests = [];
  const harness = createBackgroundModuleHarness({ file: new URL('./useCatalogPage.js', import.meta.url), exportName: 'useCatalogPage',
    modules: {
      '../services/catalogRead.js': { readCatalog: async (_type, { cursor }) => {
        requests.push(cursor);
        if (!cursor) return { items: [{ id: ids[0], name: 'Jay', coverUrl: '/media/covers/youtube?url=upstream' }], hasMore: true, nextCursor: 'two' };
        if (cursor === 'two') return { items: [{ id: 'art_youtube_UCmerged', canonicalArtistId: ids[0], name: 'Jay', coverUrl: '/media/covers/0123456789abcdef.jpg' }], hasMore: true, nextCursor: 'three' };
        return { items: [{ id: ids[1], name: 'Jay' }], hasMore: false, nextCursor: null };
      } },
      '../services/apiBase.js': { getApiBaseUrl: () => 'stable-artist-page-id' },
      '../store/useUIStore.js': { useUIStore },
    },
    globals: { AbortController }, render: (exports, props) => exports.useCatalogPage('artists', props),
  });
  harness.render({ query: 'Jay' });
  await flushBackgroundAsync();
  await harness.render().loadMore();
  const second = harness.render();
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].coverUrl, '/media/covers/0123456789abcdef.jpg');
  await second.loadMore();
  assert.deepEqual(Array.from(harness.render().items, item => item.id), ids);
  assert.deepEqual(requests, [undefined, 'two', 'three']);
  harness.unmount();
});

test('merged local and YouTube pages follow the server cursor rather than the merged row count', async () => {
  const requests = [];
  const local = Array.from({ length:20 }, (_,i) => ({ id:`local-${i}`, name:'Same' }));
  const youtube = Array.from({ length:20 }, (_,i) => ({ id:`yt:artist:UC${i}`, name:'Same', source:'youtube' }));
  const harness = createBackgroundModuleHarness({ file: new URL('./useCatalogPage.js',import.meta.url), exportName:'useCatalogPage',
    modules: {
      '../services/catalogRead.js': { readCatalog: async (_type, options) => {
        requests.push(options.cursor);
        return requests.length === 1
          ? { items:[...local,...youtube], hasMore:true, nextCursor:'after-first', sourceWarnings:[] }
          : { items:[{id:'last-local'}], hasMore:false, nextCursor:null, sourceWarnings:[{source:'youtube',code:'unavailable'}] };
      } },
      '../services/apiBase.js': { getApiBaseUrl: () => 'test-merged-pages' },
      '../store/useUIStore.js': { useUIStore },
    },
    globals:{ AbortController }, render: (exports, props) => exports.useCatalogPage('artists',props),
  });
  harness.render({query:'Same',limit:20}); await flushBackgroundAsync();
  let page=harness.render();
  assert.equal(page.items.length,40);
  assert.equal(page.items.filter(item=>item.name==='Same').length,40,'same-name sources are not deduplicated');
  await page.loadMore(); page=harness.render();
  assert.deepEqual(requests,[undefined,'after-first']);
  assert.equal(page.items.length,41);
  assert.equal(page.hasMore,false);
  assert.equal(page.sourceWarnings[0].code,'unavailable');
  await page.loadMore(); assert.deepEqual(requests,[undefined,'after-first'],'a finite source cannot loop the last page');
  harness.unmount();
});


test('source change immediately retains local results, refreshes, and rejects an old in-flight YouTube page', async () => {
  const requests=[];
  const local={id:'local',name:'Local'};
  const fixture=createBackgroundModuleHarness({file:new URL('./useCatalogPage.js',import.meta.url),exportName:'useCatalogPage',
    modules:{
      '../services/musicSources.js':musicSources,
      '../services/apiBase.js':{getApiBaseUrl:()=> 'source-revision-pages'},
      '../store/useUIStore.js': { useUIStore },
      '../services/catalogRead.js':{readCatalog:(_type,options)=>new Promise(resolve=>requests.push({options,resolve}))},
    },globals:{AbortController},render:(exports,props)=>exports.useCatalogPage('artists',props),
  });
  fixture.render({query:'Same'});
  requests[0].resolve({items:[local,{id:'yt:artist:UCold',source:'youtube'}],hasMore:true,nextCursor:'after-first'});
  await flushBackgroundAsync();let page=fixture.render();assert.equal(page.items.length,2);
  const oldMore=page.loadMore();
  musicSources.notifyMusicSourcesChanged();
  page=fixture.render();assert.deepEqual(Array.from(page.items,item=>item.id),['local']);
  assert.equal(requests.length,3);
  requests[1].resolve({items:[{id:'yt:artist:UCstale',source:'youtube'}],hasMore:false,nextCursor:null});
  await oldMore;page=fixture.render();assert.deepEqual(Array.from(page.items,item=>item.id),['local']);
  requests[2].resolve({items:[local],hasMore:false,nextCursor:null});
  await flushBackgroundAsync();page=fixture.render();assert.deepEqual(Array.from(page.items,item=>item.id),['local']);
  fixture.unmount();
});

test('source changes invalidate a catalog page restored from persistent storage before the first fetch', async () => {
  const base = 'persistent-source-revision-pages';
  const accountId = 'browser-member';
  const key = JSON.stringify([base, 'artists', '', '', '', '', 20, accountId]);
  const sourceRevision = musicSources.getMusicSourcesRevision();
  const local = { id: 'local', name: 'Local' };
  const oldSource = { id: 'yt:artist:UCold', source: 'youtube' };
  let snapshots = { [key]: { page: { items: [local, oldSource], status: 'ready', sourceRevision }, revision: 42 } };
  const requests = [];
  const fixture = createBackgroundModuleHarness({ file: new URL('./useCatalogPage.js', import.meta.url), exportName: 'useCatalogPage',
    modules: {
      '../services/musicSources.js': musicSources,
      '../services/apiBase.js': { getApiBaseUrl: () => base },
      '../store/useUIStore.js': { useUIStore },
      '../services/accountBrowseSync.js': {
        currentCatalogRevision: () => 42,
        readBrowseSnapshot: () => snapshots,
        clearBrowseSnapshot: () => { snapshots = {}; },
        writeBrowseSnapshot: (_base, _account, _kind, value) => { snapshots = value; },
      },
      '../services/catalogRead.js': { readCatalog: () => new Promise(resolve => requests.push(resolve)) },
    }, globals: { AbortController }, render: (exports, props) => exports.useCatalogPage('artists', props),
  });
  const initial = fixture.render({ allowAll: true });
  assert.deepEqual(Array.from(initial.items, item => item.id), [local.id, oldSource.id]);
  assert.equal(requests.length, 0);

  musicSources.notifyMusicSourcesChanged('youtube-music');
  assert.deepEqual(Array.from(fixture.render().items, item => item.id), [local.id]);
  assert.equal(requests.length, 1);
  requests[0]({ items: [local] });
  await flushBackgroundAsync();
  assert.deepEqual(Array.from(fixture.render().items, item => item.id), [local.id]);
  fixture.unmount();
});

test('source filter isolates search cache entries and forwards source to readCatalog', async () => {
  const requests = [];
  const harness = createBackgroundModuleHarness({
    file: new URL('./useCatalogPage.js', import.meta.url),
    exportName: 'useCatalogPage',
    modules: {
      '../services/catalogRead.js': {
        readCatalog: async (_type, options) => {
          requests.push({ source: options.source, cursor: options.cursor });
          const id = options.source === 'kugou' ? 'art_kugou_1' : 'art_youtube_1';
          return { items: [{ id, name: 'Jay', source: options.source || 'youtube' }], hasMore: false, nextCursor: null };
        },
      },
      '../services/apiBase.js': { getApiBaseUrl: () => 'source-filter-catalog-pages' },
      '../store/useUIStore.js': { useUIStore },
    },
    globals: { AbortController },
    render: (exports, props) => exports.useCatalogPage('artists', props),
  });
  harness.render({ query: 'Jay', language: 'all', source: 'youtube' });
  await flushBackgroundAsync();
  assert.deepEqual(Array.from(harness.render().items, item => item.id), ['art_youtube_1']);

  harness.render({ query: 'Jay', language: 'all', source: 'kugou' });
  await flushBackgroundAsync();
  assert.deepEqual(Array.from(harness.render().items, item => item.id), ['art_kugou_1']);
  assert.deepEqual(requests, [{ source: 'youtube', cursor: undefined }, { source: 'kugou', cursor: undefined }]);
  harness.unmount();
});
