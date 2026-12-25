// Pure JS / WebCrypto primitives for native KuGou Music (official appid=1005)
// Runs cleanly on Cloudflare Workers and Node 20+ with zero external dependencies.

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

export const KUGOU_APPID = '1005';
export const KUGOU_ANDROID_SALT = 'OIlwieks28dk2k092lksi2UIkp';
export const KUGOU_WEB_SALT = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt';
export const KUGOU_KEY_SALT = '57ae12eb6890223e355ccfcb74edf70d';
export const KUGOU_LOGIN_TOKEN_AES_KEY = '90b8382a1bb4ccdcf063102053fd75b8';
export const KUGOU_LOGIN_TOKEN_AES_IV = 'f063102053fd75b8';

// KuGou Android r_register_dev RSA-1024 public key modulus (hex) & exponent.
export const KUGOU_REGISTER_RSA_MODULUS_HEX =
  'c8006ed03842d2628209bd314984ca5ed6cfe06e30c95f9d4704d9c49791d7a9'
  + '35ba950ecb0bc8ebf5f5994f0bac927a7eb151b3c1de343303fa539c83136ecc'
  + 'fd7d7e511e2dbce18eaa9f784c9b50d443e75865979e0a5e216e46c684066a8d'
  + '6b998580bbaa22d73f5790286bb14742e83244e44db6d707ffe162c5c7002d45';
export const KUGOU_REGISTER_RSA_EXPONENT_HEX = '10001';

// ---- Pure JS RFC 1321 MD5 ----

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = Uint32Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0,
);

function rotl32(x, n) {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

export function md5(input) {
  const bytes = input instanceof Uint8Array ? input : encoder.encode(String(input ?? ''));
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 8) >>> 6) * 64 + 64;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, bitLen >>> 0, true);
  view.setUint32(padLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < padLen; offset += 64) {
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i += 1) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const word = view.getUint32(offset + g * 4, true);
      const sum = (a + f + MD5_K[i] + word) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotl32(sum, MD5_SHIFTS[i])) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return bytesToHex(out);
}

export function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex) {
  const clean = String(hex).replace(/^0x/i, '');
  const padded = clean.length % 2 === 1 ? `0${clean}` : clean;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

// ---- KuGou Parameter Signatures & Device Identity ----

function sortedParamString(params) {
  if (!params || typeof params !== 'object') return '';
  return Object.keys(params)
    .filter((key) => params[key] !== undefined && params[key] !== null)
    .sort()
    .map((key) => `${key}=${String(params[key])}`)
    .join('');
}

export function signatureAndroidParams(params, body = '') {
  const bodyStr = body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return md5(`${KUGOU_ANDROID_SALT}${sortedParamString(params)}${bodyStr}${KUGOU_ANDROID_SALT}`);
}

export function signatureWebParams(params) {
  return md5(`${KUGOU_WEB_SALT}${sortedParamString(params)}${KUGOU_WEB_SALT}`);
}

export function signKey(hash, { appid = KUGOU_APPID, mid = '', userid = '0' } = {}) {
  return md5(`${String(hash)}${KUGOU_KEY_SALT}${String(appid)}${String(mid)}${String(userid)}`);
}

export function calculateMid(guid) {
  const digest = md5(String(guid));
  return BigInt(`0x${digest}`).toString(10);
}

export function generateGuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return bytesToHex(bytes);
}

// ---- AES-128-CBC (WebCrypto) & BigInt RSA-1024 PKCS#1 v1.5 ----

function toFixed16Bytes(value) {
  if (value instanceof Uint8Array) {
    if (value.length !== 16) throw new RangeError('AES-128 key/iv must be 16 bytes');
    return value;
  }
  const bytes = encoder.encode(String(value));
  if (bytes.length !== 16) throw new RangeError('AES-128 key/iv must be 16 bytes');
  return bytes;
}

export async function aes128CbcEncrypt(plaintext, key, iv) {
  const keyBytes = toFixed16Bytes(key);
  const ivBytes = toFixed16Bytes(iv);
  const data = plaintext instanceof Uint8Array ? plaintext : encoder.encode(String(plaintext));
  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['encrypt']);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: ivBytes }, cryptoKey, data);
  return new Uint8Array(cipher);
}

export async function aes128CbcDecrypt(ciphertext, key, iv) {
  const keyBytes = toFixed16Bytes(key);
  const ivBytes = toFixed16Bytes(iv);
  const data = ciphertext instanceof Uint8Array ? ciphertext : hexToBytes(ciphertext);
  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivBytes }, cryptoKey, data);
  return decoder.decode(plain);
}

function modPow(base, exponent, modulus) {
  if (modulus === 1n) return 0n;
  let result = 1n;
  let b = base % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    e >>= 1n;
    b = (b * b) % modulus;
  }
  return result;
}

export function rsaEncryptPkcs1v15(
  data,
  modulusHex = KUGOU_REGISTER_RSA_MODULUS_HEX,
  exponentHex = KUGOU_REGISTER_RSA_EXPONENT_HEX,
) {
  const message = data instanceof Uint8Array ? data : encoder.encode(String(data));
  const modBytes = hexToBytes(modulusHex);
  const k = modBytes.length;
  if (message.length > k - 11) {
    throw new RangeError('RSA PKCS#1 v1.5 message exceeds key capacity');
  }
  const psLen = k - message.length - 3;
  const ps = new Uint8Array(psLen);
  crypto.getRandomValues(ps);
  for (let i = 0; i < psLen; i += 1) {
    while (ps[i] === 0) {
      ps[i] = crypto.getRandomValues(new Uint8Array(1))[0];
    }
  }
  const em = new Uint8Array(k);
  em[0] = 0x00;
  em[1] = 0x02;
  em.set(ps, 2);
  em[2 + psLen] = 0x00;
  em.set(message, 3 + psLen);

  const m = BigInt(`0x${bytesToHex(em)}`);
  const n = BigInt(`0x${modulusHex}`);
  const e = BigInt(`0x${exponentHex}`);
  const c = modPow(m, e, n);
  const outHex = c.toString(16).padStart(k * 2, '0');
  return hexToBytes(outHex);
}

export async function encryptRegisterDevPayload(payloadObj) {
  const aesKey = bytesToHex(crypto.getRandomValues(new Uint8Array(3)));
  const md5Key = md5(aesKey);
  const encryptKey = md5Key.slice(0, 16);
  const iv = md5Key.slice(16, 32);
  const plaintext = JSON.stringify(payloadObj);
  const cipherBytes = await aes128CbcEncrypt(plaintext, encryptKey, iv);
  const rsaPayload = JSON.stringify({ aes: aesKey, uid: 0, token: '' });
  const rsaKeyBytes = rsaEncryptPkcs1v15(encoder.encode(rsaPayload));
  return {
    aesKey,
    p: bytesToHex(rsaKeyBytes),
    bodyBase64: bytesToBase64(cipherBytes),
    plainBase64: bytesToBase64(encoder.encode(plaintext)),
  };
}

export async function decryptRegisterDevResponse(cipherBytes, aesKey) {
  const md5Key = md5(aesKey);
  const encryptKey = md5Key.slice(0, 16);
  const iv = md5Key.slice(16, 32);
  const text = await aes128CbcDecrypt(cipherBytes, encryptKey, iv);
  return JSON.parse(text);
}

// ---- AES-256-CBC & Raw RSA-1024 (Right Zero-Padded) for v5/login_by_token ----

function toFixedBytes(value, expectedLen, label) {
  const bytes = value instanceof Uint8Array ? value : encoder.encode(String(value));
  if (bytes.length !== expectedLen) {
    throw new RangeError(`${label} must be ${expectedLen} bytes`);
  }
  return bytes;
}

export async function aes256CbcEncryptHex(plaintext, key32, iv16) {
  const keyBytes = toFixedBytes(key32, 32, 'AES-256 key');
  const ivBytes = toFixedBytes(iv16, 16, 'AES-256 iv');
  const data = plaintext instanceof Uint8Array ? plaintext : encoder.encode(String(plaintext));
  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['encrypt']);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: ivBytes }, cryptoKey, data);
  return bytesToHex(new Uint8Array(cipher));
}

export async function aes256CbcDecryptHex(cipherHex, key32, iv16) {
  const keyBytes = toFixedBytes(key32, 32, 'AES-256 key');
  const ivBytes = toFixedBytes(iv16, 16, 'AES-256 iv');
  const data = cipherHex instanceof Uint8Array ? cipherHex : hexToBytes(cipherHex);
  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivBytes }, cryptoKey, data);
  return decoder.decode(plain);
}

export function rsaEncryptRawRightZeroHex(
  plaintext,
  modulusHex = KUGOU_REGISTER_RSA_MODULUS_HEX,
  exponentHex = KUGOU_REGISTER_RSA_EXPONENT_HEX,
) {
  const message = plaintext instanceof Uint8Array ? plaintext : encoder.encode(String(plaintext));
  const modBytes = hexToBytes(modulusHex);
  const k = modBytes.length;
  if (message.length > k) {
    throw new RangeError('RSA raw message exceeds key size');
  }
  const em = new Uint8Array(k);
  em.set(message, 0);
  const m = BigInt(`0x${bytesToHex(em)}`);
  const n = BigInt(`0x${modulusHex}`);
  const e = BigInt(`0x${exponentHex}`);
  if (m >= n) {
    throw new RangeError('RSA raw message integer exceeds modulus');
  }
  const c = modPow(m, e, n);
  return c.toString(16).padStart(k * 2, '0');
}

export async function buildTokenRefreshBody({ dfid = '-', userid, token, nowMs = Date.now(), tempKey = null }) {
  const dateNow = Number.isFinite(Number(nowMs)) ? Math.floor(Number(nowMs)) : Date.now();
  const clienttime = Math.floor(dateNow / 1000);
  const resolvedTempKey = typeof tempKey === 'string' && tempKey.length === 16
    ? tempKey.toLowerCase()
    : bytesToHex(crypto.getRandomValues(new Uint8Array(8)));
  const p3 = await aes256CbcEncryptHex(
    JSON.stringify({ clienttime, token: String(token ?? '') }),
    KUGOU_LOGIN_TOKEN_AES_KEY,
    KUGOU_LOGIN_TOKEN_AES_IV,
  );
  const tempMd5 = md5(resolvedTempKey);
  const tempIv = tempMd5.slice(16, 32);
  const params = await aes256CbcEncryptHex('{}', tempMd5, tempIv);
  const pk = rsaEncryptRawRightZeroHex(
    JSON.stringify({ clienttime_ms: dateNow, key: resolvedTempKey }),
  );
  return {
    body: {
      dfid: String(dfid || '-'),
      p3,
      plat: 1,
      t1: 0,
      t2: 0,
      t3: 'MCwwLDAsMCwwLDAsMCwwLDA=',
      pk,
      params,
      userid: String(userid ?? ''),
      clienttime_ms: dateNow,
    },
    tempKey: resolvedTempKey,
  };
}

// ---- Inline Pure JS QR Code SVG Generator (ISO/IEC 18004, ECC-L, Byte mode, v1..v10) ----

const QR_VERSIONS = [
  null,
  { size: 21, total: 26, ecPerBlock: 7, blocks: [1], align: [] },
  { size: 25, total: 44, ecPerBlock: 10, blocks: [1], align: [6, 18] },
  { size: 29, total: 70, ecPerBlock: 15, blocks: [1], align: [6, 22] },
  { size: 33, total: 100, ecPerBlock: 20, blocks: [1], align: [6, 26] },
  { size: 37, total: 134, ecPerBlock: 26, blocks: [1], align: [6, 30] },
  { size: 41, total: 172, ecPerBlock: 18, blocks: [2], align: [6, 34] },
  { size: 45, total: 196, ecPerBlock: 20, blocks: [2], align: [6, 22, 38] },
  { size: 49, total: 242, ecPerBlock: 24, blocks: [2], align: [6, 24, 42] },
  { size: 53, total: 292, ecPerBlock: 30, blocks: [2], align: [6, 26, 46] },
  { size: 57, total: 346, ecPerBlock: 18, blocks: [2, 2], align: [6, 28, 50] },
];

const QR_FORMAT_BITS_L_MASK0 = 0x77c4; // ECC L (01), mask 0 (000), BCH + XOR 0x5412

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j += 1) {
      rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

function encodeQrCodewords(dataBytes) {
  let version = 0;
  let dataCapacity = 0;
  for (let v = 1; v < QR_VERSIONS.length; v += 1) {
    const spec = QR_VERSIONS[v];
    const numBlocks = spec.blocks.reduce((sum, n) => sum + n, 0);
    const cap = spec.total - numBlocks * spec.ecPerBlock;
    const headerBytes = v >= 10 ? 3 : 2; // 4-bit mode + 8/16-bit len + 4-bit terminator
    if (dataBytes.length + headerBytes <= cap) {
      version = v;
      dataCapacity = cap;
      break;
    }
  }
  if (!version) throw new RangeError('QR code payload exceeds maximum supported length');

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(dataBytes.length, version >= 10 ? 16 : 8);
  for (const b of dataBytes) pushBits(b, 8);
  pushBits(0, Math.min(4, dataCapacity * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  for (let i = 0; codewords.length < dataCapacity; i += 1) {
    codewords.push(i % 2 === 0 ? 0xec : 0x11);
  }

  const spec = QR_VERSIONS[version];
  const numBlocks = spec.blocks.reduce((sum, n) => sum + n, 0);
  const shortBlockLen = Math.floor(dataCapacity / numBlocks);
  const longBlocks = dataCapacity % numBlocks;
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let b = 0; b < numBlocks; b += 1) {
    const len = shortBlockLen + (b >= numBlocks - longBlocks ? 1 : 0);
    const block = Uint8Array.from(codewords.slice(offset, offset + len));
    offset += len;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
  }

  const interleaved = [];
  const maxDataLen = shortBlockLen + (longBlocks > 0 ? 1 : 0);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) if (i < block.length) interleaved.push(block[i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const ec of ecBlocks) interleaved.push(ec[i]);
  }
  return { version, spec, bytes: Uint8Array.from(interleaved) };
}

function buildQrMatrix(text) {
  const dataBytes = encoder.encode(String(text));
  const { version, spec, bytes } = encodeQrCodewords(dataBytes);
  const n = spec.size;
  const grid = Array.from({ length: n }, () => new Uint8Array(n));
  const reserved = Array.from({ length: n }, () => new Uint8Array(n));

  const setModule = (r, c, dark) => {
    if (r >= 0 && r < n && c >= 0 && c < n) {
      grid[r][c] = dark ? 1 : 0;
      reserved[r][c] = 1;
    }
  };

  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const inBox = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark = inBox && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setModule(top + r, left + c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  for (let i = 8; i < n - 8; i += 1) {
    setModule(6, i, i % 2 === 0);
    setModule(i, 6, i % 2 === 0);
  }
  setModule(n - 8, 8, true); // Dark module

  const coords = spec.align;
  for (const r of coords) {
    for (const c of coords) {
      if (reserved[r][c]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setModule(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Reserve and write format info (ECC L, mask 0)
  const writeFormat = (bits) => {
    for (let i = 0; i <= 5; i += 1) setModule(8, i, ((bits >>> (14 - i)) & 1) === 1);
    setModule(8, 7, ((bits >>> 8) & 1) === 1);
    setModule(8, 8, ((bits >>> 7) & 1) === 1);
    setModule(7, 8, ((bits >>> 6) & 1) === 1);
    for (let i = 9; i < 15; i += 1) setModule(14 - i, 8, ((bits >>> (14 - i)) & 1) === 1);
    for (let i = 0; i < 8; i += 1) setModule(8, n - 1 - i, ((bits >>> i) & 1) === 1);
    for (let i = 0; i < 7; i += 1) setModule(n - 7 + i, 8, ((bits >>> (14 - i)) & 1) === 1);
  };
  writeFormat(QR_FORMAT_BITS_L_MASK0);

  if (version >= 7) {
    // Version info bits for v7..v10
    const VERSION_BITS = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3 };
    const vBits = VERSION_BITS[version];
    for (let i = 0; i < 18; i += 1) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      setModule(a, b, bit);
      setModule(b, a, bit);
    }
  }

  // Place data bits in zigzag order with mask 0 ((r + c) % 2 === 0)
  let bitIdx = 0;
  const totalBits = bytes.length * 8;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < n; step += 1) {
      const r = upward ? n - 1 - step : step;
      for (let j = 0; j < 2; j += 1) {
        const c = right - j;
        if (reserved[r][c]) continue;
        const rawBit = bitIdx < totalBits ? ((bytes[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) : 0;
        bitIdx += 1;
        grid[r][c] = rawBit ^ (((r + c) & 1) === 0 ? 1 : 0);
      }
    }
  }
  return grid;
}

export function renderQrSvg(text, { size = 240, margin = 4 } = {}) {
  const matrix = buildQrMatrix(text);
  const dim = matrix.length + margin * 2;
  const parts = [];
  for (let r = 0; r < matrix.length; r += 1) {
    for (let c = 0; c < matrix.length; c += 1) {
      if (matrix[r][c]) parts.push(`M${c + margin},${r + margin}h1v1h-1z`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${size}" height="${size}" shape-rendering="crispEdges"><rect width="${dim}" height="${dim}" fill="#ffffff"/><path d="${parts.join('')}" fill="#000000"/></svg>`;
}
