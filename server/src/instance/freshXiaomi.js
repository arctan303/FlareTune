import { readBoundedJson } from './httpSecurity.js';
import * as xiaomi from './xiaomi/adapter.js';
import { createTicket, serveMedia } from './xiaomi/media.js';
import { fail, opaqueId, publicStatus, readRecord, saveRecord, validId } from './xiaomi/store.js';

const API = '/api/speakers';
const TEST_AUDIO_URL = 'https://www.w3schools.com/html/horse.mp3';
const QR_TTL = 5 * 60_000;
const COMMAND_TTL = 45_000;
const COMMANDS = new Set(['play', 'stop', 'test', 'pause', 'resume', 'volume', 'seek']);

async function unchanged(context, record) {
  const current = await readRecord(context);
  if (current.revision !== record.revision) fail('SPEAKER_CHANGED', 409);
  return current;
}

async function beginLogin(context, adapter) {
  const previous = await readRecord(context);
  const now = Date.now();
  if (previous.value.lastLoginAt && now - previous.value.lastLoginAt < 15_000) fail('SPEAKER_RATE_LIMITED', 429);
  const login = { id: opaqueId(), sessionHash: context.session.tokenHash, expiresAt: now + QR_TTL };
  const reserved = await saveRecord(context, previous, { ...previous.value, lastLoginAt: now, login });
  await unchanged(context, reserved);
  const qr = await adapter.beginQr();
  const expiresAt = Math.min(qr.expiresAt, login.expiresAt);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) fail('XIAOMI_QR_EXPIRED', 410);
  await saveRecord(context, reserved, { ...reserved.value, login: { ...login, state: qr.state, expiresAt } });
  return { loginId: login.id, qrDataUrl: qr.qrDataUrl, expiresAt };
}

function requireLogin(record, session, loginId) {
  const login = record.value.login;
  if (!validId(loginId) || login?.id !== loginId || login.sessionHash !== session.tokenHash) fail('SPEAKER_LOGIN_NOT_FOUND', 404);
  if (login.expiresAt <= Date.now()) fail('XIAOMI_QR_EXPIRED', 410);
  if (!login.state || login.processing?.until > Date.now()) fail('SPEAKER_BUSY', 409);
  return login;
}

function deviceList(devices, previous = []) {
  if (!Array.isArray(devices) || devices.length > 64) fail('SPEAKER_INVALID_DEVICES', 502);
  const prior = new Map(previous.map(device => [device.minaId, device.id]));
  const seen = new Set();
  return devices.filter(device => typeof device?.id === 'string' && device.id.length > 0 && device.id.length <= 256
    && !/[\u0000-\u001f\u007f;]/.test(device.id) && !seen.has(device.id) && seen.add(device.id))
    .map(device => ({ id: prior.get(device.id) || opaqueId(), minaId: device.id,
      name: String(device.name || '小爱音箱').slice(0, 128), hardware: String(device.hardware || '').slice(0, 64),
      supported: device.hardware === 'L05B' }));
}

async function pollLogin(context, loginId, signal, adapter) {
  const previous = await readRecord(context);
  let login = requireLogin(previous, context.session, loginId);
  login = { ...login, processing: { until: Date.now() + 90_000 } };
  let current = await saveRecord(context, previous, { ...previous.value, login });
  try {
    await unchanged(context, current);
    if (!login.credentials) {
      const result = await adapter.pollQr(login.state, { signal });
      if (login.expiresAt <= Date.now()) fail('XIAOMI_QR_EXPIRED', 410);
      login = { ...login, state: result.state };
      if (result.phase === 'confirmed') login.credentials = result.login;
      if (!login.credentials) {
        await saveRecord(context, current, { ...current.value, login: { ...login, processing: null } });
        return { phase: 'waiting' };
      }
      // Confirmed credentials stay encrypted across a retry of the exchange.
      current = await saveRecord(context, current, { ...current.value, login });
      await unchanged(context, current);
    }
    const account = await adapter.exchange(login.credentials, login.state);
    await unchanged(context, current);
    const devices = deviceList(await adapter.listDevices(account));
    if (login.expiresAt <= Date.now()) fail('XIAOMI_QR_EXPIRED', 410);
    current = await saveRecord(context, current, { lastLoginAt: current.value.lastLoginAt,
      binding: { id: opaqueId(), account, devices, tickets: {} }, login: null });
    return { phase: 'ready', ...publicStatus(current) };
  } catch (error) {
    const keepLogin = login.expiresAt > Date.now() && error?.code !== 'XIAOMI_QR_EXPIRED';
    try { await saveRecord(context, current, { ...current.value, login: keepLogin ? { ...login, processing: null } : null }); }
    catch { /* A newer revision owns the QR state. */ }
    throw error;
  }
}

function requireBinding(record) {
  const binding = record.value.binding;
  if (!binding?.account || binding.needsReconnect) fail('SPEAKER_RECONNECT_REQUIRED', 409);
  return binding;
}

async function invalidateExpired(context, record, error) {
  if (error?.code !== 'XIAOMI_AUTH_EXPIRED') return;
  const bindingId = record.value.binding.id;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const latest = await readRecord(context);
      const binding = latest.value.binding;
      if (binding?.id !== bindingId || !binding.account) return;
      await saveRecord(context, latest, { ...latest.value,
        binding: { ...binding, account: null, command: null, tickets: {}, needsReconnect: true } });
      return;
    } catch (cause) {
      if (cause?.code !== 'SPEAKER_CHANGED') return;
    }
  }
}

async function refreshDevices(context, adapter) {
  const record = await readRecord(context);
  const binding = requireBinding(record);
  if (binding.command?.until > Date.now()) fail('SPEAKER_BUSY', 409);
  try {
    const devices = deviceList(await adapter.listDevices(binding.account), binding.devices);
    const supported = new Set(devices.filter(device => device.supported).map(device => device.id));
    const tickets = Object.fromEntries(Object.entries(binding.tickets).filter(([id, ticket]) => supported.has(id) && ticket.expiresAt > Date.now()));
    return publicStatus(await saveRecord(context, record, { ...record.value, binding: { ...binding, devices, tickets } }));
  } catch (error) { await invalidateExpired(context, record, error); throw error; }
}

function selectedDevice(binding, speakerId) {
  if (!validId(speakerId)) fail('INVALID_REQUEST');
  const device = binding.devices.find(item => item.id === speakerId && item.supported && item.hardware === 'L05B');
  if (!device) fail('SPEAKER_NOT_FOUND', 404);
  return device;
}

const validAudioId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const safeNumber = (value, maximum) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= maximum ? value : null;

function activeTicket(binding, device, session) {
  const ticket = binding.tickets[device.id];
  return ticket && ticket.expiresAt > Date.now() && ticket.sessionHash === session.tokenHash ? ticket : null;
}

const unknownPlayback = volume => ({ audioId: null, positionSeconds: null, durationSeconds: null, volume, status: null, matched: null });

async function playbackState(context, input, adapter) {
  const record = await readRecord(context);
  const binding = requireBinding(record);
  const device = selectedDevice(binding, input.speakerId);
  if (binding.command?.until > Date.now()) return { playback: unknownPlayback(null) };
  let reported;
  try { reported = await adapter.getPlaybackState(binding.account, device.minaId); }
  catch (error) { await invalidateExpired(context, record, error); throw error; }
  const current = await readRecord(context);
  if (current.revision !== record.revision) return { playback: unknownPlayback(null) };
  const volume = safeNumber(reported?.volume, 100);
  const ticket = activeTicket(binding, device, context.session);
  if (!validAudioId(ticket?.audioId) || !validAudioId(reported?.audioId)) return { playback: unknownPlayback(volume) };
  if (reported.audioId !== ticket.audioId) return { playback: { ...unknownPlayback(volume), matched: false } };
  return { playback: { audioId: ticket.audioId, positionSeconds: safeNumber(reported.positionSeconds, 86400),
    durationSeconds: safeNumber(reported.durationSeconds, 86400), volume,
    status: ['idle', 'playing', 'paused'].includes(reported.status) ? reported.status : null, matched: true } };
}

function validateControls(input, action) {
  if (!validId(input.speakerId)) fail('INVALID_REQUEST');
  if (action === 'volume' && (!Number.isInteger(input.volume) || safeNumber(input.volume, 100) === null)) fail('INVALID_REQUEST');
  if ((action === 'seek' || (action === 'play' && input.positionSeconds !== undefined))
    && safeNumber(input.positionSeconds, 85500) === null) fail('INVALID_REQUEST');
}

function sendCommand(adapter, action, account, device, input, audioUrl) {
  switch (action) {
  case 'stop': return adapter.stopMusic(account, device);
  case 'pause': return adapter.pauseMusic(account, device);
  case 'resume': return adapter.resumeMusic(account, device);
  case 'volume': return adapter.setVolume(account, device, input.volume);
  case 'seek': return adapter.seekMusic(account, device, input.positionSeconds);
  default: return adapter.playMusic(account, device, audioUrl, { positionSeconds: action === 'play' ? input.positionSeconds : undefined });
  }
}

async function command(context, input, action, origin, adapter) {
  validateControls(input, action);
  const record = await readRecord(context);
  const binding = requireBinding(record);
  const device = selectedDevice(binding, input.speakerId);
  if (binding.command?.until > Date.now()) fail('SPEAKER_BUSY', 409);
  const tickets = Object.fromEntries(Object.entries(binding.tickets).filter(([, ticket]) => ticket.expiresAt > Date.now()));
  if (['play', 'stop', 'test'].includes(action)) delete tickets[device.id];
  if (['pause', 'resume', 'seek'].includes(action)) {
    const ticket = activeTicket(binding, device, context.session);
    if (!ticket) fail('SPEAKER_PLAYBACK_EXPIRED', 409);
    if (action === 'seek' && ticket.durationSeconds > 0 && input.positionSeconds > ticket.durationSeconds) fail('INVALID_REQUEST');
  }
  let audioUrl = TEST_AUDIO_URL;
  if (action === 'play') {
    const created = await createTicket(context, record, binding, device, input.songId, origin);
    if (created.ticket.durationSeconds > 0 && input.positionSeconds > created.ticket.durationSeconds) fail('INVALID_REQUEST');
    tickets[device.id] = created.ticket;
    audioUrl = created.audioUrl;
  }
  const lease = { id: opaqueId(), until: Date.now() + COMMAND_TTL };
  const reserved = await saveRecord(context, record, { ...record.value, binding: { ...binding, tickets, command: lease } });
  await unchanged(context, reserved);
  let result;
  try { result = await sendCommand(adapter, action, binding.account, device.minaId, input, audioUrl); }
  catch (error) {
    if (error?.code === 'XIAOMI_AUTH_EXPIRED') {
      await invalidateExpired(context, reserved, error);
      fail('XIAOMI_AUTH_EXPIRED', 409);
    }
    result = { outcome: 'uncertain' };
  }
  const outcome = ['sent', 'uncertain', 'failed'].includes(result?.outcome) ? result.outcome : 'uncertain';
  const audioId = outcome !== 'failed' && validAudioId(result?.audioId) ? result.audioId : null;
  try {
    const latest = await readRecord(context);
    if (latest.value.binding?.id !== binding.id || latest.value.binding.command?.id !== lease.id) return { outcome: 'uncertain' };
    const next = latest.value.binding;
    next.command = null;
    if (action === 'play' && next.tickets[device.id] && audioId) next.tickets[device.id].audioId = audioId;
    if (outcome === 'failed' && ['play', 'test'].includes(action)) delete next.tickets[device.id];
    await saveRecord(context, latest, { ...latest.value, binding: next });
  } catch { return { outcome: 'uncertain' }; }
  return { outcome, ...(action === 'play' ? { playback: { audioId } } : {}),
    ...(action === 'seek' || (action === 'play' && input.positionSeconds > 0) ? { protocolVerified: false } : {}) };
}

export async function handleFreshXiaomi(request, context, success) {
  const url = new URL(request.url);
  const { pathname } = url;
  if (pathname !== API && !pathname.startsWith(`${API}/`)) return null;
  const adapter = context.services?.xiaomiAdapter ?? xiaomi;
  try {
    if (pathname === API && request.method === 'GET') return success(publicStatus(await readRecord(context)));
    if (pathname === API && request.method === 'DELETE') {
      await readBoundedJson(request);
      const record = await readRecord(context);
      return success(publicStatus(await saveRecord(context, record, { lastLoginAt: record.value.lastLoginAt })));
    }
    if (request.method !== 'POST') return null;
    const action = pathname.slice(API.length + 1);
    if (!['login', 'login/poll', 'devices', 'state'].includes(action) && !COMMANDS.has(action)) return null;
    const input = await readBoundedJson(request);
    if (action === 'login') return success(await beginLogin(context, adapter));
    if (action === 'login/poll') return success(await pollLogin(context, input.loginId, request.signal, adapter));
    if (action === 'devices') return success(await refreshDevices(context, adapter));
    if (action === 'state') return success(await playbackState(context, input, adapter));
    return success(await command(context, input, action, url.origin, adapter));
  } catch (error) {
    if (error instanceof xiaomi.XiaomiError) fail(error.code, error.status === 401 ? 409 : error.status);
    throw error;
  }
}

export const handleFreshXiaomiMedia = serveMedia;
