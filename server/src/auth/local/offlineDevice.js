import { listeningSchemaReady } from '../../instance/listeningSchema.js';

const proofFormat = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();

async function digest(domain, value) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`FlareTune ${domain} v1:${value}`)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function offlineDeviceSession(db, request, session, sessionToken, now = Date.now()) {
  const accountId = request.headers.get('X-FlareTune-Expected-Account');
  const proof = request.headers.get('X-FlareTune-Offline-Device');
  if (!accountId || accountId.length > 128 || !proof || (proof !== '1' && !proofFormat.test(proof))) return {};
  if (!await listeningSchemaReady(db)) return {};
  const origin = new URL(request.url).origin;

  const matchingSession = session?.mode === 'normal' && session.account.accountId === accountId;
  if (proof !== '1') {
    const proofHash = await digest('offline proof', `${origin}:${proof}`);
    const owner = await db.prepare(`SELECT p.deleted, a.status FROM offline_device_proofs p
      LEFT JOIN accounts a ON a.account_id = p.account_id WHERE p.proof_hash = ? AND p.account_id = ?`)
      .bind(proofHash, accountId).first();
    if (owner?.deleted === 1) return { offlineAccountState: { accountId, state: 'deleted' } };
    if (owner?.status === 'disabled') return { offlineAccountState: { accountId, state: 'disabled' } };
    if (owner?.status === 'active') return matchingSession
      ? { offlineDeviceToken: proof }
      : { offlineAccountState: { accountId, state: 'reauthenticate' } };
  }
  if (!matchingSession) return {};

  // One proof per opt-in session. It cannot be converted back to a session
  // cookie and the database only stores its domain-separated digest.
  const offlineDeviceToken = await digest('offline device', `${origin}:${sessionToken}`);
  const proofHash = await digest('offline proof', `${origin}:${offlineDeviceToken}`);
  await db.prepare(`INSERT INTO offline_device_proofs(proof_hash, account_id)
    SELECT ?, a.account_id FROM accounts a
    JOIN account_sessions s ON s.account_id = a.account_id
    JOIN account_credentials c ON c.account_id = a.account_id
    WHERE a.account_id = ? AND a.status = 'active' AND s.token_hash = ?
      AND s.mode = 'normal' AND s.revoked_at IS NULL AND s.expires_at > ? AND c.must_change_password = 0
    ON CONFLICT(proof_hash) DO NOTHING`).bind(proofHash, accountId, session.tokenHash, now).run();
  const issued = await db.prepare(`SELECT 1 AS valid FROM offline_device_proofs
    WHERE proof_hash = ? AND account_id = ? AND deleted = 0`).bind(proofHash, accountId).first();
  return issued ? { offlineDeviceToken } : {};
}
