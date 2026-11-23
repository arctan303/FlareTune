import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from '../subsonic/test-support.js';
import { encodeAlbumId } from './localAlbumRead.js';

test('worker requires normal authenticated same-account writes for the mixed library', async () => {
  const f = await fixture();
  const album = { source: 'local', kind: 'album', id: encodeAlbumId('Artist', 'Album') };
  const load = auth => f.api('account/library', 'GET', undefined, auth);
  const save = (auth, headers) => f.api('account/library/items', 'POST', album, auth, headers);
  try {
    const member = await f.signIn('member');
    assert.equal((await save(member, { 'X-CSRF-Token': 'invalid' })).status, 403);
    assert.equal((await save(member, { 'X-FlareTune-Expected-Account': f.owner })).status, 409);
    assert.equal((await load({ cookie: '', session: {} })).status, 401);
    const saved = await save(member);
    assert.equal(saved.status, 200);
    assert.equal(saved.headers.get('Cache-Control'), 'private, no-store');
    assert.ok((await saved.json()).data.items.some(item => item.id === album.id));
    assert.ok((await (await load()).json()).data.items.every(item => item.kind === 'playlist'));
    const confirmed = (await (await load(member)).json()).data;
    assert.ok(confirmed.items.some(item => item.id === album.id));
  } finally { f.close(); }
});
