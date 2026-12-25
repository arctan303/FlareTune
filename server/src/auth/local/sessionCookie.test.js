import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NORMAL_SESSION_MS,
  LIMITED_SESSION_MS,
  SESSION_COOKIE,
  sessionCookie,
  clearSessionCookie,
  tokenFromCookie,
} from './sessionCookie.js';

const VALID_TOKEN = 'A'.repeat(43);

test('sessionCookie supports Strict default and Secure None cross-origin mode', () => {
  const now = 1_700_000_000_000;
  const normal = sessionCookie(VALID_TOKEN, { now });
  assert.match(normal, new RegExp(`^${SESSION_COOKIE}=${VALID_TOKEN}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(NORMAL_SESSION_MS / 1000)}; Secure$`));

  const limited = sessionCookie(VALID_TOKEN, { mode: 'must_change_password', sameSite: 'None', now });
  assert.match(limited, new RegExp(`^${SESSION_COOKIE}=${VALID_TOKEN}; Path=/; HttpOnly; SameSite=None; Max-Age=${Math.floor(LIMITED_SESSION_MS / 1000)}; Secure$`));

  const local = sessionCookie(VALID_TOKEN, { secure: false, now });
  assert.ok(local.includes('SameSite=Strict'));
  assert.ok(!local.includes('; Secure'));

  assert.throws(() => sessionCookie(VALID_TOKEN, { secure: false, sameSite: 'None' }), TypeError);
  assert.throws(() => sessionCookie('short-token'), TypeError);
  assert.throws(() => sessionCookie(VALID_TOKEN, { mode: 'invalid' }), TypeError);
});

test('clearSessionCookie respects sameSite and secure options', () => {
  assert.equal(
    clearSessionCookie(),
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure`,
  );
  assert.equal(
    clearSessionCookie({ sameSite: 'None' }),
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=None; Max-Age=0; Secure`,
  );
  assert.equal(
    clearSessionCookie({ secure: false }),
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
  );
  assert.throws(() => clearSessionCookie({ secure: false, sameSite: 'None' }), TypeError);
  assert.throws(() => clearSessionCookie({ sameSite: 'Lax' }), TypeError);
});

test('tokenFromCookie extracts a single valid 43-char session token', () => {
  assert.equal(tokenFromCookie(`${SESSION_COOKIE}=${VALID_TOKEN}`), VALID_TOKEN);
  assert.equal(tokenFromCookie(`foo=bar; ${SESSION_COOKIE}=${VALID_TOKEN}; baz=1`), VALID_TOKEN);
  assert.equal(tokenFromCookie(`${SESSION_COOKIE}=${VALID_TOKEN}; ${SESSION_COOKIE}=${VALID_TOKEN}`), null);
  assert.equal(tokenFromCookie(`${SESSION_COOKIE}=invalid`), null);
  assert.equal(tokenFromCookie(undefined), null);
});
