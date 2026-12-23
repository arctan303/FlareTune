import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePathname, parseAppLocation, formatPath, syncBrowserHistory, returnToOriginRoute, returnToParentRoute, returnFromSidebarWorkspace, DEFAULT_PAGE } from './navigation.js';

test('service lists round-trip as distinct settings pages', () => {
  for (const [name, section] of [['lyrics', 'admin-lyric-sources'], ['models', 'admin-ai-plans']]) {
    const path = '/settings/features/services/' + name;
    const route = { type: 'page', page: 'settings', section };
    assert.deepEqual(parsePathname(path), route);
    assert.equal(formatPath(route), path);
  }
});

test('parsePathname resolves root or empty string to default home page', () => {
  assert.deepEqual(parsePathname(''), { type: 'page', page: DEFAULT_PAGE });
  assert.deepEqual(parsePathname('/'), { type: 'page', page: DEFAULT_PAGE });
  assert.deepEqual(parsePathname('///'), { type: 'page', page: DEFAULT_PAGE });
});

test('parsePathname resolves standard primary pages', () => {
  assert.deepEqual(parsePathname('/home'), { type: 'page', page: 'home' });
  assert.deepEqual(parsePathname('/discover'), { type: 'page', page: 'discover', view: 'overview', language: 'all' });
  assert.deepEqual(parsePathname('/discover/songs'), { type: 'page', page: 'discover', view: 'songs', language: 'all' });
  assert.deepEqual(parseAppLocation({ pathname: '/discover/albums', search: '?lang=zh' }), { type: 'page', page: 'discover', view: 'albums', language: 'zh' });
  assert.equal(formatPath({ type: 'page', page: 'discover', view: 'songs', language: 'ja' }), '/discover/songs?lang=ja');
  assert.deepEqual(parsePathname('/stats'), { type: 'page', page: 'stats', tab: 'songs' });
  assert.deepEqual(parseAppLocation({ pathname: '/stats', search: '?tab=artists' }), { type: 'page', page: 'stats', tab: 'artists' });
  assert.equal(formatPath({ type: 'page', page: 'stats', tab: 'artists' }), '/stats?tab=artists');
  assert.deepEqual(parsePathname('/history'), { type: 'page', page: 'history' });
  assert.deepEqual(parsePathname('/search'), { type: 'page', page: 'search' });
  assert.deepEqual(parsePathname('/roam'), { type: 'page', page: 'discover', view: 'overview', language: 'all' });
  assert.equal(formatPath({ type: 'page', page: 'roam' }), '/discover');
  assert.deepEqual(parsePathname('/library'), { type: 'page', page: 'library' });
  assert.deepEqual(parsePathname('/settings'), { type: 'page', page: 'settings', section: 'appearance' });
  assert.deepEqual(parsePathname('/assistant'), { type: 'page', page: DEFAULT_PAGE });
  assert.deepEqual(parsePathname('/xiaoa'), { type: 'page', page: DEFAULT_PAGE });
});

test('settings sections have direct URLs and round-trip through browser history', () => {
  const sections = ['appearance', 'personal', 'connections', 'admin-lyrics', 'admin-ai', 'admin-extensions', 'admin-add-song', 'admin-accounts', 'admin-system'];
  for (const section of sections) {
    const route = { type: 'page', page: 'settings', section };
    assert.deepEqual(parsePathname(formatPath(route)), route);
  }
  assert.deepEqual(parsePathname('/settings/admin'), { type: 'page', page: 'settings', section: 'admin-system' });
  assert.deepEqual(parsePathname('/settings/admin/instance'), { type: 'page', page: 'settings', section: 'admin-system' });
  assert.equal(formatPath({ type: 'page', page: 'settings', section: 'admin-lyrics' }), '/settings/features/lyrics');
  assert.equal(formatPath({ type: 'page', page: 'settings', section: 'admin-ai' }), '/settings/features/ai');
  assert.equal(formatPath({ type: 'page', page: 'settings', section: 'admin-extensions' }), '/settings/features/sources');
  assert.equal(formatPath(parsePathname('/settings/admin/catalog')), '/settings/admin/catalog');
  assert.equal(formatPath(parsePathname('/settings/admin/catalog/new')), '/settings/admin/catalog/new');
  assert.deepEqual(parsePathname('/settings/unknown'), { type: 'page', page: 'settings', section: 'appearance' });
  assert.equal(formatPath({ type: 'page', page: 'settings' }), '/settings/appearance');
});

test('retired plugin pages route to built-in extension settings', () => {
  for (const path of ['/plugins', '/plugins/_/delivery', '/plugins/_/sources', '/plugins/_/install',
    '/plugins/youtube-music/connection', '/plugins/external/overview?source=remote&version=2.0.0']) {
    const route = parseAppLocation(new URL(path, 'https://flaretune.test'));
    assert.deepEqual(route, { type: 'page', page: 'settings', section: 'admin-services' });
    assert.equal(formatPath(route), '/settings/features/services');
  }
  for (const path of ['/settings/plugins', '/settings/admin/plugins', '/settings/plugins/youtube-music/overview']) {
    const route = parseAppLocation(new URL(path, 'https://flaretune.test'));
    assert.deepEqual(route, { type: 'page', page: 'settings', section: 'admin-extensions' });
    assert.equal(formatPath(route), '/settings/features/sources');
  }
  assert.deepEqual(parsePathname('/catalog'), { type: 'page', page: 'settings', section: 'admin-catalog' });
  assert.deepEqual(parsePathname('/catalog/upload'), { type: 'page', page: 'settings', section: 'admin-add-song' });
  assert.equal(formatPath({ type: 'page', page: 'settings', section: 'admin-catalog' }), '/settings/admin/catalog');
  assert.equal(formatPath({ type: 'page', page: 'settings', section: 'admin-add-song' }), '/settings/admin/catalog/new');
  for (const path of ['/plugin', '/assistant/memory', '/xiaoa']) {
    assert.deepEqual(parsePathname(path), { type: 'page', page: DEFAULT_PAGE });
  }
});

test('the native lyrics workspace restores a song and section from its own URL', () => {
  for (const section of ['current', 'tools', 'candidates']) {
    const route = { type: 'page', page: 'lyrics', songId: 'song 你好', section };
    assert.deepEqual(parsePathname(formatPath(route)), route);
  }
  assert.deepEqual(parsePathname('/lyrics/song/unknown'),
    { type: 'page', page: 'lyrics', songId: 'song', section: 'current' });
  assert.deepEqual(parsePathname('/lyrics'), { type: 'page', page: DEFAULT_PAGE });
});

function browserHistory(start, inspect) {
  const previousWindow = globalThis.window, previousCustomEvent = globalThis.CustomEvent;
  const location = { pathname: '', search: '' }, entries = [{ url: start, state: null }], moves = [];
  let index = 0;
  const setLocation = url => { const parsed = new URL(url, 'https://test.example'); location.pathname = parsed.pathname; location.search = parsed.search; };
  setLocation(start);
  const history = {
    state: null, get length() { return entries.length; },
    replaceState(state, _title, url) { const target = url || entries[index].url; entries[index] = { url: target, state }; this.state = state; setLocation(target); },
    pushState(state, _title, url) { entries.splice(index + 1, entries.length, { url, state }); index++; this.state = state; setLocation(url); },
    go(delta) { moves.push(delta); index += delta; assert.ok(index >= 0 && index < entries.length); this.state = entries[index].state; setLocation(entries[index].url); },
    back() { this.go(-1); },
  };
  globalThis.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  globalThis.window = { location, history, dispatchEvent() {} };
  try { inspect({ location, history, moves, entries }); }
  finally { globalThis.window = previousWindow; globalThis.CustomEvent = previousCustomEvent; }
}

test('a direct category page returns to host roam without requiring the roam plugin', () => {
  browserHistory('/explore/zh', ({ location, moves }) => {
    assert.equal(returnToOriginRoute('/roam'), 'replace');
    assert.equal(location.pathname, '/roam'); assert.deepEqual(moves, []);
  });
});

test('parsePathname strips query params and hash correctly', () => {
  assert.deepEqual(parsePathname('/search?q=test#top'), { type: 'page', page: 'search' });
  assert.deepEqual(parsePathname('/roam?lang=zh'), { type: 'page', page: 'discover', view: 'overview', language: 'all' });
});

test('parsePathname resolves artist routes with percent-encoded or plain names', () => {
  assert.deepEqual(parsePathname('/artist/Jay%20Chou'), { type: 'artist', name: 'Jay Chou', view: 'overview' });
  assert.deepEqual(parsePathname('/artist/周杰伦'), { type: 'artist', name: '周杰伦', view: 'overview' });
  assert.deepEqual(parsePathname('/artist/%E5%91%A8%E6%9D%B0%E4%BC%A6'), { type: 'artist', name: '周杰伦', view: 'overview' });
  assert.deepEqual(parsePathname('/artist/周杰伦/songs'), { type: 'artist', name: '周杰伦', view: 'songs' });
  assert.deepEqual(parsePathname('/artist/周杰伦/albums'), { type: 'artist', name: '周杰伦', view: 'albums' });
});

test('artist URLs preserve source hints until replaced with a stable id', () => {
  const hint = { type: 'artist', name: 'Jay Chou', source: 'youtube', view: 'albums' };
  assert.equal(formatPath(hint), '/artist/Jay%20Chou/albums?source=youtube');
  assert.deepEqual(parseAppLocation({ pathname: '/artist/Jay%20Chou/albums', search: '?source=youtube' }), hint);
  assert.equal(formatPath({ ...hint, id: 'art_youtube_UCjay' }), '/artist/art_youtube_UCjay/albums');
});

test('parsePathname resolves playlist routes', () => {
  assert.deepEqual(parsePathname('/playlist/daily'), { type: 'playlist', id: 'daily' });
  assert.deepEqual(parsePathname('/playlist/user-favorites-1'), { type: 'playlist', id: 'user-favorites-1' });
});

test('parsePathname falls back to home on unrecognized paths', () => {
  assert.deepEqual(parsePathname('/nonexistent-page'), { type: 'page', page: DEFAULT_PAGE });
});

test('formatPath produces clean canonical URL strings', () => {
  assert.equal(formatPath({ type: 'page', page: 'home' }), '/home');
  assert.equal(formatPath({ type: 'page', page: 'search' }), '/search');
  assert.equal(formatPath({ type: 'artist', name: '周杰伦' }), '/artist/%E5%91%A8%E6%9D%B0%E4%BC%A6');
  assert.equal(formatPath({ type: 'artist', name: '周杰伦', view: 'songs' }), '/artist/%E5%91%A8%E6%9D%B0%E4%BC%A6/songs');
  assert.equal(formatPath({ type: 'artist', name: '周杰伦', view: 'albums' }), '/artist/%E5%91%A8%E6%9D%B0%E4%BC%A6/albums');
  assert.equal(formatPath({ type: 'playlist', id: 'daily' }), '/playlist/daily');
  assert.equal(formatPath(null), '/home');
});

test('music browser routes round-trip through direct URLs', () => {
  const routes = [
    { type: 'album', id: 'YWJjXzEyMw' },
    { type: 'explore', language: 'zh', view: 'overview' },
    { type: 'explore', language: 'ja', view: 'songs' },
    { type: 'explore', language: 'en', view: 'artists' },
    { type: 'top-songs' },
    { type: 'top-artists' },
  ];
  for (const route of routes) assert.deepEqual(parsePathname(formatPath(route)), route);
  assert.deepEqual(parsePathname('/library/top-albums'), { type: 'page', page: 'library' });
  assert.deepEqual(parseAppLocation({ pathname: '/search', search: '?q=caixukun&type=albums&lang=zh' }),
    { type: 'page', page: 'search', query: 'caixukun', view: 'albums', language: 'zh' });
  assert.equal(formatPath({ type: 'page', page: 'search', query: '周杰伦', view: 'songs', language: 'zh' }),
    '/search?q=%E5%91%A8%E6%9D%B0%E4%BC%A6&type=songs&lang=zh');
  assert.equal(formatPath({ type: 'page', page: 'search', query: '周杰伦', source: 'kugou' }),
    '/search?q=%E5%91%A8%E6%9D%B0%E4%BC%A6&source=kugou');
  assert.deepEqual(parseAppLocation({ pathname: '/search', search: '?q=jay&source=kugou' }),
    { type: 'page', page: 'search', query: 'jay', view: 'overview', language: 'all', source: 'kugou' });
  assert.equal(formatPath({ type: 'artist', id: 'art_loc_jay', name: '周杰伦', sourceFilter: 'kugou' }),
    '/artist/art_loc_jay?filter=kugou');
  assert.deepEqual(parseAppLocation({ pathname: '/artist/art_loc_jay/songs', search: '?filter=youtube' }),
    { type: 'artist', name: 'art_loc_jay', id: 'art_loc_jay', source: 'local', view: 'songs', sourceFilter: 'youtube' });
  assert.equal(formatPath({ type: 'artist', name: 'Jay Chou', source: 'youtube', sourceFilter: 'kugou' }),
    '/artist/Jay%20Chou?source=youtube&filter=kugou');
  assert.deepEqual(parseAppLocation({ pathname: '/artist/Jay%20Chou', search: '?source=youtube&filter=kugou' }),
    { type: 'artist', name: 'Jay Chou', source: 'youtube', view: 'overview', sourceFilter: 'kugou' });
});

test('returnToParentRoute goes back to an actual parent entry and preserves its scroll history', () => {
  const previousWindow = globalThis.window;
  let backCalls = 0;
  globalThis.window = {
    location: { pathname: '/artist/Jay/songs', search: '' },
    history: {
      state: { url: '/artist/Jay/songs', from: '/artist/Jay' },
      length: 3,
      back: () => { backCalls += 1; },
    },
  };
  try {
    assert.equal(returnToParentRoute('/artist/Jay'), 'back');
    assert.equal(backCalls, 1);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('album return follows the route that opened it, including search and artist subpages', () => {
  const previousWindow = globalThis.window;
  const origins = [
    '/search?q=%E5%91%A8%E6%9D%B0%E4%BC%A6&type=albums',
    '/artist/%E5%91%A8%E6%9D%B0%E4%BC%A6/albums',
    '/explore/zh/albums',
    '/library/top-albums',
  ];
  try {
    for (const from of origins) {
      let backCalls = 0;
      globalThis.window = {
        location: { pathname: '/album/example', search: '' },
        history: {
          state: { url: '/album/example', from },
          length: 3,
          back: () => { backCalls += 1; },
        },
      };
      assert.equal(returnToOriginRoute('/library'), 'back', from);
      assert.equal(backCalls, 1, from);
    }
  } finally {
    globalThis.window = previousWindow;
  }
});

test('direct album URL returns to the library without following an unrelated history entry', () => {
  const previousWindow = globalThis.window;
  const previousCustomEvent = globalThis.CustomEvent;
  const location = { pathname: '/album/example', search: '' };
  let backCalls = 0;
  globalThis.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  globalThis.window = {
    location,
    history: {
      state: { url: '/album/example', from: 'https://elsewhere.example' },
      length: 2,
      back: () => { backCalls += 1; },
      replaceState(state, _title, url) { this.state = state; location.pathname = url; },
    },
    dispatchEvent: () => {},
  };
  try {
    assert.equal(returnToOriginRoute('/library'), 'replace');
    assert.equal(location.pathname, '/library');
    assert.equal(backCalls, 0);
  } finally {
    globalThis.window = previousWindow;
    globalThis.CustomEvent = previousCustomEvent;
  }
});

test('direct child URLs replace themselves with their parent and retain entry metadata', () => {
  const previousWindow = globalThis.window;
  const previousCustomEvent = globalThis.CustomEvent;
  const events = [];
  globalThis.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  const location = { pathname: '/explore/zh/songs', search: '' };
  const history = {
    state: null,
    length: 1,
    replaceState(state, _title, url) { this.state = state; location.pathname = url; },
  };
  globalThis.window = { location, history, dispatchEvent: (event) => events.push(event) };
  try {
    assert.equal(returnToParentRoute('/explore/zh'), 'replace');
    assert.equal(location.pathname, '/explore/zh');
    assert.equal(history.state.url, '/explore/zh');
    assert.ok(history.state.scrollEntryId);
    assert.equal(events[0].detail.replace, true);
    const firstEntryId = history.state.scrollEntryId;
    syncBrowserHistory('/explore/zh?lang=zh', { replace: true });
    assert.equal(history.state.url, '/explore/zh?lang=zh');
    assert.notEqual(history.state.scrollEntryId, firstEntryId);
  } finally {
    globalThis.window = previousWindow;
    globalThis.CustomEvent = previousCustomEvent;
  }
});

test('sidebar return goes to the page that opened the workspace after internal section changes', () => {
  const previousWindow = globalThis.window;
  const previousCustomEvent = globalThis.CustomEvent;
  globalThis.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  try {
    for (const [origin, workspace, section] of [
      ['/home', '/settings/appearance', '/settings/features/sources'],
      ['/search?q=jazz', '/settings/appearance', '/settings/admin/system'],
      ['/explore/zh', '/settings/appearance', '/settings/features/sources'],
    ]) {
      const location = { pathname: origin.split('?')[0], search: origin.includes('?') ? `?${origin.split('?')[1]}` : '' };
      const entries = [{ url: origin, state: null }];
      const moves = [];
      const setLocation = (url) => {
        const [pathname, query] = url.split('?');
        location.pathname = pathname;
        location.search = query ? `?${query}` : '';
      };
      const history = {
        state: null,
        get length() { return entries.length; },
        replaceState(state, _title, url) {
          const destination = url || entries[entries.length - 1].url;
          entries[entries.length - 1] = { url: destination, state };
          this.state = state;
          setLocation(destination);
        },
        pushState(state, _title, url) {
          entries.push({ url, state });
          this.state = state;
          setLocation(url);
        },
        go(delta) {
          moves.push(delta);
          const entry = entries[entries.length - 1 + delta];
          this.state = entry.state;
          setLocation(entry.url);
        },
      };
      globalThis.window = { location, history, dispatchEvent: () => {} };
      syncBrowserHistory(workspace);
      syncBrowserHistory(section);
      assert.equal(history.state.sidebarOrigin, origin);
      assert.equal(history.state.sidebarDepth, 2);
      assert.equal(returnFromSidebarWorkspace('/home'), 'back');
      assert.deepEqual(moves, [-2]);
      assert.equal(location.pathname + location.search, origin);
    }
  } finally {
    globalThis.window = previousWindow;
    globalThis.CustomEvent = previousCustomEvent;
  }
});

test('direct workspace links return to home without following unrelated browser history', () => {
  const previousWindow = globalThis.window;
  const previousCustomEvent = globalThis.CustomEvent;
  const location = { pathname: '/assistant/memory', search: '' };
  let backCalls = 0;
  globalThis.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  globalThis.window = {
    location,
    history: {
      state: null,
      length: 3,
      go: () => { backCalls += 1; },
      replaceState(state, _title, url) { this.state = state; if (url) location.pathname = url; },
    },
    dispatchEvent: () => {},
  };
  try {
    assert.equal(returnFromSidebarWorkspace('/home'), 'replace');
    assert.equal(location.pathname, '/home');
    assert.equal(backCalls, 0);
  } finally {
    globalThis.window = previousWindow;
    globalThis.CustomEvent = previousCustomEvent;
  }
});

test('each visit to the same route gets a separate scroll position key', () => {
  const previousWindow = globalThis.window;
  const previousCustomEvent = globalThis.CustomEvent;
  const location = { pathname: '/home', search: '' };
  const entries = [{ url: '/home', state: null }];
  globalThis.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
  globalThis.window = {
    location,
    history: {
      state: null,
      replaceState(state, _title, url) {
        this.state = state;
        entries[entries.length - 1] = { url: url || location.pathname, state };
        if (url) location.pathname = url;
      },
      pushState(state, _title, url) {
        this.state = state;
        entries.push({ url, state });
        location.pathname = url;
      },
    },
    dispatchEvent: () => {},
  };
  try {
    syncBrowserHistory('/library/top-albums');
    syncBrowserHistory('/home');
    assert.equal(entries[0].url, '/home');
    assert.equal(entries[2].url, '/home');
    assert.notEqual(entries[0].state.scrollEntryId, entries[2].state.scrollEntryId);
    assert.equal(entries[2].state.from, '/library/top-albums');
  } finally {
    globalThis.window = previousWindow;
    globalThis.CustomEvent = previousCustomEvent;
  }
});
