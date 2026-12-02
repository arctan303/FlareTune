import { InstanceRequestError } from '../freshAuth.js';

const encoder = new TextEncoder();
const domain = encoder.encode('FlareTune native AI provider key v1');

const unavailable = () => new InstanceRequestError('AI_CREDENTIAL_UNAVAILABLE', 503, 'AI provider credential is unavailable');
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
const decode = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));

async function encryptionKey(env) {
  if (typeof env?.SETUP_SECRET !== 'string' || env.SETUP_SECRET.length < 32) throw unavailable();
  const material = await crypto.subtle.importKey('raw', encoder.encode(env.SETUP_SECRET), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: domain, info: domain },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

function cipherConfig(iv, { id, kind, protocol, baseUrl }) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode(JSON.stringify([id, kind, protocol, baseUrl])) };
}

export async function sealProviderKey(env, provider, apiKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const result = await crypto.subtle.encrypt(cipherConfig(iv, provider), await encryptionKey(env), encoder.encode(apiKey));
  return { cipher: encode(result), iv: encode(iv) };
}

export async function openProviderKey(env, provider, cipher, iv) {
  if (typeof iv !== 'string' || !/^[A-Za-z0-9_-]{16}$/u.test(iv) || typeof cipher !== 'string'
    || cipher.length > 8192 || !/^[A-Za-z0-9_-]+$/u.test(cipher)) throw unavailable();
  try {
    const result = await crypto.subtle.decrypt(cipherConfig(decode(iv), provider), await encryptionKey(env), decode(cipher));
    return new TextDecoder('utf-8', { fatal: true }).decode(result);
  } catch {
    throw unavailable();
  }
}
