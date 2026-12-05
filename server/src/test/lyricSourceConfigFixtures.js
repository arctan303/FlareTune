import { deflateSync } from 'node:zlib';

const KRC_KEY = Uint8Array.from([64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105]);

export function encodeKrc(text) {
  const compressed = deflateSync(Buffer.from(text, 'utf8'));
  const encrypted = Uint8Array.from(compressed, (byte, index) => byte ^ KRC_KEY[index % KRC_KEY.length]);
  return Buffer.concat([Buffer.from('krc1'), Buffer.from(encrypted)]).toString('base64');
}

export const encodeKrcLanguage = content => Buffer.from(JSON.stringify({ version: 1, content }), 'utf8').toString('base64');

export const TEST_LYRIC_SOURCES = {
  lrclib: { enabled: true, baseUrl: 'https://lrclib.net/api' },
  custom_krc: { enabled: true, searchUrl: 'https://krc.example.com/search', downloadUrl: 'https://krc.example.com/download', translationLanguage: 'zh' },
  custom_lrc: { enabled: true, searchUrl: 'https://lrc.example.com/search', downloadUrl: 'https://lrc.example.com/download', translationLanguage: 'zh' },
};
