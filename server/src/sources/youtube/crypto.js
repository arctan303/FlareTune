import { YouTubeError } from './core.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const DOMAIN = encoder.encode('FlareTune YouTube Music extension v1');

function toBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function fromBase64Url(value) {
  const padded = value.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveAesKey(env) {
  const secret = env?.SETUP_SECRET;
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new YouTubeError('YOUTUBE_SECRET_UNAVAILABLE', 503, 'SETUP_SECRET is missing or too short');
  }
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: DOMAIN, info: DOMAIN },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function validYouTubeCredentials(value) {
  return !!value
    && typeof value === 'object'
    && !Array.isArray(value)
    && ['clientId', 'clientSecret', 'refreshToken'].every(
      key => typeof value[key] === 'string'
        && value[key].length >= 8
        && value[key].length <= (key === 'refreshToken' ? 8192 : 2048)
        && !/[\s\u0000-\u001f\u007f]/u.test(value[key]),
    );
}

export async function sealExtensionSecrets(env, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Invalid secret payload');
  }
  const plaintext = encoder.encode(JSON.stringify(value));
  if (plaintext.length > 32768) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Secret payload exceeds maximum size');
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(env);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: DOMAIN }, key, plaintext);
  return {
    secretsEnc: toBase64Url(new Uint8Array(cipher)),
    secretsIv: toBase64Url(iv),
  };
}

export async function openExtensionSecrets(env, secretsEnc, secretsIv) {
  if (
    typeof secretsEnc !== 'string'
    || typeof secretsIv !== 'string'
    || secretsEnc.length > 50000
    || !/^[A-Za-z0-9_-]{16}$/u.test(secretsIv)
    || !/^[A-Za-z0-9_-]+$/u.test(secretsEnc)
  ) {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'Stored YouTube credentials are malformed');
  }
  const key = await deriveAesKey(env);
  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64Url(secretsIv), additionalData: DOMAIN },
      key,
      fromBase64Url(secretsEnc),
    );
  } catch {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'Failed to decrypt stored YouTube credentials');
  }
  let parsed;
  try {
    parsed = JSON.parse(decoder.decode(plaintext));
  } catch {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'Corrupted YouTube credentials payload');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'Invalid YouTube credentials payload');
  }
  return parsed;
}
