import {
  AI_PROTOCOLS, AI_SOURCES, effectiveAiBaseUrl, normalizeGenerationOptions, validateAiBaseUrl,
} from '../../../shared/extensions/web/ai-gateway/shared/aiProtocols.js';
import { openProviderKey, sealProviderKey } from './ai/credentials.js';
import { fetchProviderModels, requestProviderText } from './ai/transport.js';
import { InstanceRequestError } from './freshAuth.js';

export const LYRICS_AI_PURPOSE = 'lyrics_translation';

const liveAdmin = `EXISTS (SELECT 1 FROM account_sessions s
  JOIN accounts a USING (account_id) JOIN account_credentials c USING (account_id)
  WHERE s.token_hash = ? AND a.account_id = ? AND s.mode = 'normal' AND s.revoked_at IS NULL AND s.expires_at > ?
    AND a.status = 'active' AND a.role = 'admin' AND c.must_change_password = 0)`;
const providerColumns = `id, name, kind, base_url, config_json, enabled, updated_at,
  (api_key_enc IS NOT NULL AND api_key_iv IS NOT NULL) AS has_key`;
const providerWithKey = `${providerColumns}, api_key_enc, api_key_iv`;
const profileColumns = 'id, provider_id, model, purpose, config_json, is_default, updated_at';
const providerFields = new Set(['name', 'kind', 'protocol', 'baseUrl', 'apiKey', 'enabled', 'expectedUpdatedAt']);
const profileFields = new Set(['providerId', 'model', 'purpose', 'generationOptions', 'enableThinking', 'isDefault', 'expectedUpdatedAt']);
const versionFields = new Set(['expectedUpdatedAt']);
const planVersionFields = new Set(['expectedUpdatedAt', 'expectedProviderUpdatedAt']);
const planDestinationFields = ['kind', 'protocol', 'baseUrl', 'apiKey'];
const planFields = new Set(['name', ...planDestinationFields, 'enabled', 'model', 'generationOptions', 'enableThinking', ...planVersionFields]);
const planModelFields = new Set(['id', ...planDestinationFields, ...planVersionFields]);
const planColumns = `p.*, (p.api_key_enc IS NOT NULL AND p.api_key_iv IS NOT NULL) AS has_key,
  m.id AS profile_id, m.model, m.purpose, m.config_json AS profile_config,
  m.is_default, m.updated_at AS profile_updated_at`;
const planFrom = 'ai_providers p LEFT JOIN ai_model_profiles m ON m.provider_id = p.id';
const selectedPlan = id => `EXISTS (SELECT 1 FROM instance_settings WHERE key = 'lyrics.ai' AND json_extract(value_json, '$.aiProfileId') = ${id})`;
const selectedOrLegacyPlan = `(${selectedPlan('ai_model_profiles.id')} OR (ai_model_profiles.purpose = 'lyrics_translation'
  AND ai_model_profiles.is_default = 1 AND NOT EXISTS (SELECT 1 FROM instance_settings WHERE key = 'lyrics.ai'
    AND json_type(value_json, '$.aiProfileId') IS NOT NULL)))`;

const invalid = message => new InstanceRequestError('INVALID_REQUEST', 400, message);
const conflict = () => new InstanceRequestError('CONFLICT', 409, 'AI configuration or administrator authority changed');
const forbidden = () => new InstanceRequestError('FORBIDDEN', 403, 'Active administrator session required');
const notFound = () => new InstanceRequestError('NOT_FOUND', 404, 'AI configuration was not found');
const unconfigured = () => new InstanceRequestError('AI_NOT_CONFIGURED', 503, 'No enabled AI plan for lyric translation');
const planInUse = () => new InstanceRequestError('AI_PLAN_IN_USE', 409, 'Choose a different AI plan in the feature settings before deleting it');

function guardArgs(session) {
  if (session?.mode !== 'normal' || session.account?.role !== 'admin' || !session.tokenHash || !session.account.accountId) {
    throw forbidden();
  }
  return [session.tokenHash, session.account.accountId, new Date().toISOString()];
}

async function requireAdmin({ db, session }) {
  const authorization = await db.prepare(`SELECT ${liveAdmin} AS allowed`).bind(...guardArgs(session)).first();
  if (authorization?.allowed !== 1) throw forbidden();
}

async function listAdminRows({ db, session }, table, columns, order, format) {
  const { results } = await db.prepare(`SELECT ${columns}, auth.allowed FROM (SELECT ${liveAdmin} AS allowed) auth
    LEFT JOIN ${table} ON auth.allowed = 1 ORDER BY ${order}`).bind(...guardArgs(session)).all();
  if (results[0]?.allowed !== 1) throw forbidden();
  return Promise.all(results.filter(row => row.id !== null).map(format));
}

function validBody(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !allowed.has(key))) {
    throw invalid('Invalid AI configuration fields');
  }
}

function requiredText(value, max, field) {
  if (typeof value !== 'string' || value.length > max || !value.trim() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) {
    throw invalid(`Invalid AI ${field}`);
  }
  return value.trim();
}

function validId(id) {
  if (typeof id !== 'string' || !/^[a-z0-9_-]{1,80}$/iu.test(id)) throw invalid('Invalid AI configuration ID');
  return id;
}

function boolean(value, field) {
  if (typeof value !== 'boolean') throw invalid(`Invalid AI ${field}`);
  return value;
}

function expectedStamp(body) {
  const stamp = body?.expectedUpdatedAt;
  if (typeof stamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(stamp)) {
    throw invalid('An AI configuration version is required');
  }
  return stamp;
}

const updatedStamp = (previous = '') => new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();

function providerConfig(value, previous = {}) {
  const name = requiredText(value.name ?? previous.name, 80, 'provider name');
  const kind = value.kind ?? previous.kind;
  if (typeof kind !== 'string' || !Object.hasOwn(AI_SOURCES, kind)) throw invalid('Unsupported AI provider');
  const protocol = value.protocol ?? (kind === previous.kind ? previous.protocol : AI_SOURCES[kind].protocol);
  if (typeof protocol !== 'string' || !Object.hasOwn(AI_PROTOCOLS, protocol)) throw invalid('Unsupported AI protocol');
  const rawUrl = value.baseUrl ?? (kind === previous.kind && protocol === previous.protocol ? previous.baseUrl : '');
  if (typeof rawUrl !== 'string' || rawUrl.length > 2048 || rawUrl !== rawUrl.trim()) throw invalid('Invalid AI base URL');
  let baseUrl;
  try {
    const url = new URL(validateAiBaseUrl(effectiveAiBaseUrl(kind, rawUrl, protocol)));
    if (url.port || url.hostname.endsWith('.') || /^\d+(?:\.\d+){3}$/u.test(url.hostname)) throw new TypeError();
    baseUrl = url.href.replace(/\/+$/u, '');
  } catch {
    throw invalid('AI provider requires a public HTTPS base URL');
  }
  return { name, kind, protocol, baseUrl, enabled: boolean(value.enabled ?? previous.enabled ?? true, 'provider state') };
}

function providerDto(row) {
  return { id: row.id, name: row.name, kind: row.kind, protocol: JSON.parse(row.config_json).protocol,
    baseUrl: row.base_url, hasKey: row.has_key === 1, enabled: row.enabled === 1, updatedAt: row.updated_at };
}

async function hasUsableKey(env, provider, encrypted) {
  try { return Boolean(await openProviderKey(env, provider, encrypted.api_key_enc, encrypted.api_key_iv)); } catch (error) {
    if (error?.code === 'AI_CREDENTIAL_UNAVAILABLE') return false;
    throw error;
  }
}

async function maskProvider(row, env) {
  const metadata = providerDto(row);
  const hasKey = metadata.hasKey && await hasUsableKey(env, metadata, row);
  return { ...metadata, hasKey, needsKey: !hasKey };
}

function profileDto(row) {
  const { generationOptions, enableThinking } = JSON.parse(row.config_json);
  return { id: row.id, providerId: row.provider_id, model: row.model, purpose: row.purpose,
    generationOptions: generationOptions ?? {}, ...(enableThinking !== undefined && { enableThinking }),
    isDefault: row.is_default === 1, updatedAt: row.updated_at };
}

function profileConfig(value, provider, previous = {}) {
  const purpose = value.purpose ?? previous.purpose ?? LYRICS_AI_PURPOSE;
  if (purpose !== LYRICS_AI_PURPOSE) throw invalid('Unsupported AI feature');
  let generationOptions;
  const options = value.generationOptions ?? (provider.id === previous.providerId ? previous.generationOptions : {});
  try {
    generationOptions = normalizeGenerationOptions(options, provider.protocol);
  } catch {
    throw invalid('Invalid AI generation settings');
  }
  const enableThinking = value.enableThinking ?? (provider.id === previous.providerId ? previous.enableThinking : undefined);
  return { providerId: provider.id, model: requiredText(value.model ?? previous.model, 160, 'model'), purpose,
    generationOptions, ...(enableThinking !== undefined && { enableThinking: boolean(enableThinking, 'thinking state') }),
    isDefault: boolean(value.isDefault ?? previous.isDefault ?? false, 'default profile state') };
}

function validateApiKey(value) {
  if (typeof value !== 'string' || value.length > 4096 || !/^[\x21-\x7e]+$/u.test(value)) {
    throw invalid('A valid AI API key is required');
  }
  return value;
}

async function readProvider(db, id) {
  const row = await db.prepare(`SELECT ${providerColumns} FROM ai_providers WHERE id = ?`).bind(validId(id)).first();
  if (!row) throw notFound();
  return providerDto(row);
}

async function readProfile(db, id) {
  const row = await db.prepare(`SELECT ${profileColumns} FROM ai_model_profiles WHERE id = ?`).bind(validId(id)).first();
  if (!row) throw notFound();
  return profileDto(row);
}

export const listAiProviders = ctx => listAdminRows(ctx, 'ai_providers', providerWithKey, 'name, id', row => maskProvider(row, ctx.env));

export async function createAiProvider(ctx, body) {
  await requireAdmin(ctx);
  validBody(body, providerFields);
  const id = `aip_${crypto.randomUUID()}`;
  const provider = { id, ...providerConfig(body) };
  const { cipher, iv } = await sealProviderKey(ctx.env, provider, validateApiKey(body.apiKey));
  const row = await ctx.db.prepare(`INSERT INTO ai_providers (id, name, kind, base_url, api_key_enc,
    api_key_iv, config_json, enabled, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${liveAdmin} RETURNING ${providerWithKey}`)
    .bind(id, provider.name, provider.kind, provider.baseUrl, cipher, iv, JSON.stringify({ protocol: provider.protocol }),
      Number(provider.enabled), updatedStamp(), ...guardArgs(ctx.session)).first();
  if (!row) throw conflict();
  return maskProvider(row, ctx.env);
}

export async function updateAiProvider(ctx, id, body) {
  await requireAdmin(ctx);
  validBody(body, providerFields);
  const expected = expectedStamp(body);
  const previous = await readProvider(ctx.db, id);
  if (previous.updatedAt !== expected) throw conflict();
  const provider = { id, ...providerConfig(body, previous) };
  const changedProtocol = provider.protocol !== previous.protocol;
  if (changedProtocol && await ctx.db.prepare('SELECT 1 FROM ai_model_profiles WHERE provider_id = ? LIMIT 1').bind(id).first()) {
    throw new InstanceRequestError('CONFLICT', 409, 'Reassign existing model profiles before changing the provider protocol');
  }
  const changedBinding = provider.kind !== previous.kind || changedProtocol || provider.baseUrl !== previous.baseUrl;
  const apiKey = body.apiKey === '' && !changedBinding ? undefined : body.apiKey;
  const sealed = apiKey !== undefined || changedBinding || !previous.hasKey
    ? await sealProviderKey(ctx.env, provider, validateApiKey(apiKey)) : {};
  const row = await ctx.db.prepare(`UPDATE ai_providers SET name = ?, kind = ?, base_url = ?,
    api_key_enc = COALESCE(?, api_key_enc), api_key_iv = COALESCE(?, api_key_iv), config_json = ?, enabled = ?, updated_at = ?
    WHERE id = ? AND updated_at = ? AND ${liveAdmin}
      AND (? = 0 OR NOT EXISTS (SELECT 1 FROM ai_model_profiles WHERE provider_id = ?)) RETURNING ${providerWithKey}`)
    .bind(provider.name, provider.kind, provider.baseUrl, sealed.cipher ?? null, sealed.iv ?? null,
      JSON.stringify({ protocol: provider.protocol }), Number(provider.enabled), updatedStamp(expected), id, expected,
      ...guardArgs(ctx.session), Number(changedProtocol), id).first();
  if (!row) throw conflict();
  return maskProvider(row, ctx.env);
}

async function deleteAiRow(ctx, table, id, body) {
  await requireAdmin(ctx);
  validBody(body, versionFields);
  const isProvider = table === 'ai_providers';
  const referenced = 'EXISTS (SELECT 1 FROM ai_model_profiles WHERE provider_id = ai_providers.id)';
  validId(id);
  const expected = expectedStamp(body);
  const inUse = isProvider ? referenced : selectedPlan('ai_model_profiles.id');
  const removed = await ctx.db.prepare(`DELETE FROM ${table} WHERE id = ? AND updated_at = ? AND ${liveAdmin}
    AND NOT ${inUse} RETURNING id`).bind(id, expected, ...guardArgs(ctx.session)).first();
  if (!removed) {
    if (await ctx.db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND updated_at = ? AND ${liveAdmin}
      AND ${inUse}`).bind(id, expected, ...guardArgs(ctx.session)).first()) {
      if (!isProvider) throw planInUse();
      throw new InstanceRequestError('AI_PROVIDER_IN_USE', 409, 'Reassign or remove this provider’s model profiles first');
    }
    throw conflict();
  }
  return { id: removed.id, deleted: true };
}

export const deleteAiProvider = (ctx, id, body) => deleteAiRow(ctx, 'ai_providers', id, body);
export const deleteAiProfile = (ctx, id, body) => deleteAiRow(ctx, 'ai_model_profiles', id, body);

export async function listAiProviderModels(ctx, id, body, { signal } = {}) {
  await requireAdmin(ctx);
  validBody(body, versionFields);
  const expected = expectedStamp(body);
  const row = await ctx.db.prepare(`SELECT ${providerWithKey} FROM ai_providers
    WHERE id = ? AND updated_at = ? AND ${liveAdmin}`).bind(validId(id), expected, ...guardArgs(ctx.session)).first();
  if (!row) throw conflict();
  if (row.enabled !== 1 || row.has_key !== 1) {
    throw new InstanceRequestError('AI_NOT_CONFIGURED', 503, 'AI provider is disabled or missing credentials');
  }
  const provider = { id, ...providerConfig(providerDto(row)) };
  const apiKey = await openProviderKey(ctx.env, provider, row.api_key_enc, row.api_key_iv);
  const models = await fetchProviderModels(provider, apiKey, { signal, fetcher: ctx.services?.fetchAi });
  const current = await ctx.db.prepare(`SELECT 1 FROM ai_providers
    WHERE id = ? AND updated_at = ? AND ${liveAdmin}`).bind(id, expected, ...guardArgs(ctx.session)).first();
  if (!current) throw conflict();
  signal?.throwIfAborted();
  return models;
}

export const listAiProfiles = ctx => listAdminRows(ctx, 'ai_model_profiles', profileColumns, 'purpose, is_default DESC, model, id', profileDto);

function selectDefault(db, current, stamp) {
  return db.prepare(`UPDATE ai_model_profiles SET is_default = 0,
    updated_at = CASE WHEN updated_at >= ? THEN strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds') ELSE ? END
    WHERE changes() = 1 AND purpose = ? AND id <> ? AND is_default = 1`)
    .bind(stamp, stamp, current.purpose, current.id);
}

async function commitProfile(db, write, profile, stamp) {
  const statements = [write];
  if (profile.isDefault) statements.push(selectDefault(db, profile, stamp));
  const [{ results }] = await db.batch(statements);
  if (!results[0]) throw conflict();
  return profileDto(results[0]);
}

export async function createAiProfile(ctx, body) {
  await requireAdmin(ctx);
  validBody(body, profileFields);
  const { db } = ctx;
  const provider = await readProvider(db, body.providerId);
  const profile = { id: `aim_${crypto.randomUUID()}`, ...profileConfig(body, provider) };
  const stamp = updatedStamp();
  const write = db.prepare(`INSERT INTO ai_model_profiles (id, provider_id, model, purpose, config_json, is_default, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${liveAdmin} AND EXISTS (SELECT 1 FROM ai_providers WHERE id = ? AND updated_at = ?)
    RETURNING ${profileColumns}`)
    .bind(profile.id, provider.id, profile.model, profile.purpose,
      JSON.stringify({ generationOptions: profile.generationOptions, enableThinking: profile.enableThinking }),
      Number(profile.isDefault), stamp, ...guardArgs(ctx.session), provider.id, provider.updatedAt);
  return commitProfile(db, write, profile, stamp);
}

export async function updateAiProfile(ctx, id, body) {
  await requireAdmin(ctx);
  validBody(body, profileFields);
  const { db } = ctx;
  const expected = expectedStamp(body);
  const previous = await readProfile(db, id);
  if (previous.updatedAt !== expected) throw conflict();
  const provider = await readProvider(db, body.providerId ?? previous.providerId);
  const profile = { id, ...profileConfig(body, provider, previous) };
  const stamp = updatedStamp(expected);
  const encoded = JSON.stringify({ generationOptions: profile.generationOptions, enableThinking: profile.enableThinking });
  const write = db.prepare(`UPDATE ai_model_profiles SET provider_id = ?, model = ?, purpose = ?,
    config_json = CASE WHEN json_type(config_json, '$.planName') = 'text'
      THEN json_set(?, '$.planName', json_extract(config_json, '$.planName')) ELSE ? END,
    is_default = ?, updated_at = ?
    WHERE id = ? AND updated_at = ? AND ${liveAdmin}
    AND EXISTS (SELECT 1 FROM ai_providers WHERE id = ? AND updated_at = ?) RETURNING ${profileColumns}`)
    .bind(provider.id, profile.model, profile.purpose, encoded, encoded,
      Number(profile.isDefault), stamp, id, expected, ...guardArgs(ctx.session), provider.id, provider.updatedAt);
  return commitProfile(db, write, profile, stamp);
}

function joinedProfile(row) {
  if (row.profile_id === null) return null;
  return {
    id: row.profile_id, provider_id: row.id, updated_at: row.profile_updated_at,
    model: row.model, purpose: row.purpose, config_json: row.profile_config, is_default: row.is_default,
  };
}

function planDto(masked, profileRow) {
  const profile = profileRow ? profileDto(profileRow) : null;
  const label = profileRow ? JSON.parse(profileRow.config_json).planName : null;
  return { ...masked, id: profile?.id ?? masked.id, name: label || masked.name,
    model: profile?.model ?? '', generationOptions: profile?.generationOptions ?? {},
    ...(profile?.enableThinking !== undefined && { enableThinking: profile.enableThinking }),
    isDefault: profile?.isDefault ?? false, updatedAt: profile?.updatedAt ?? masked.updatedAt,
    providerUpdatedAt: masked.updatedAt };
}

export async function listAiPlans(ctx) {
  const { results } = await ctx.db.prepare(`SELECT ${planColumns}, auth.allowed
    FROM (SELECT ${liveAdmin} AS allowed) auth LEFT JOIN ai_providers p ON auth.allowed = 1
    LEFT JOIN ai_model_profiles m ON m.provider_id = p.id ORDER BY p.name, m.model, p.id, m.id`)
    .bind(...guardArgs(ctx.session)).all();
  if (results[0]?.allowed !== 1) throw forbidden();
  const providers = new Map();
  return Promise.all(results.filter(row => row.id !== null).map(async row => {
    if (!providers.has(row.id)) providers.set(row.id, maskProvider(row, ctx.env));
    return planDto(await providers.get(row.id), joinedProfile(row));
  }));
}

async function readAiPlan(db, id, session) {
  validId(id);
  const row = await db.prepare(`SELECT ${planColumns} FROM ${planFrom}
    WHERE (m.id = ? OR (p.id = ? AND m.id IS NULL)) AND ${liveAdmin} LIMIT 1`)
    .bind(id, id, ...guardArgs(session)).first();
  if (!row) throw notFound();
  const profileRow = joinedProfile(row);
  return { row, provider: providerDto(row), profile: profileRow ? profileDto(profileRow) : null,
    label: profileRow ? JSON.parse(profileRow.config_json).planName : null };
}

function checkPlanVersions(record, body) {
  const profileStamp = expectedStamp(body);
  const providerStamp = expectedStamp({ expectedUpdatedAt: body.expectedProviderUpdatedAt });
  if ((record.profile?.updatedAt ?? record.provider.updatedAt) !== profileStamp
    || record.provider.updatedAt !== providerStamp) throw conflict();
}

function currentPlanGuard(record) {
  if (!record) return { condition: '', args: [] };
  if (!record.profile) return { condition: `AND EXISTS (SELECT 1 FROM ai_providers p
    WHERE p.id = ? AND p.updated_at = ? AND NOT EXISTS (SELECT 1 FROM ai_model_profiles m WHERE m.provider_id = p.id))`,
  args: [record.provider.id, record.provider.updatedAt] };
  return { condition: `AND EXISTS (SELECT 1 FROM ai_model_profiles m JOIN ai_providers p ON p.id = m.provider_id
    WHERE m.id = ? AND m.updated_at = ? AND p.id = ? AND p.updated_at = ?)`,
  args: [record.profile.id, record.profile.updatedAt, record.provider.id, record.provider.updatedAt] };
}

const sameDestination = (left, right) => left?.kind === right.kind && left?.protocol === right.protocol && left?.baseUrl === right.baseUrl;

async function aiPlanKey(env, record, provider, value) {
  if (value !== undefined && value !== '') return validateApiKey(value);
  if (!record || !sameDestination(record.provider, provider)) return validateApiKey(value);
  return openProviderKey(env, record.provider, record.row.api_key_enc, record.row.api_key_iv);
}

function planProfile(body, provider, previous) {
  const options = previous?.provider.protocol === provider.protocol ? previous?.profile : null;
  return profileConfig({ ...body, generationOptions: body.generationOptions ?? options?.generationOptions,
    enableThinking: body.enableThinking ?? options?.enableThinking, isDefault: previous?.profile?.isDefault ?? false,
  }, provider, { model: previous?.profile?.model, purpose: previous?.profile?.purpose });
}

function insertPlanProvider(db, provider, key, stamp, guard, parameters) {
  return db.prepare(`INSERT INTO ai_providers (id, name, kind, base_url, api_key_enc, api_key_iv, config_json, enabled, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard} RETURNING ${providerWithKey}`)
    .bind(provider.id, provider.name, provider.kind, provider.baseUrl, key.cipher, key.iv,
      JSON.stringify({ protocol: provider.protocol }), Number(provider.enabled), stamp, ...parameters);
}

function writePlanProfile(db, id, profile, name, stamp, guard, parameters, update) {
  const config = JSON.stringify({ planName: name, generationOptions: profile.generationOptions, enableThinking: profile.enableThinking });
  const fields = [profile.providerId, profile.model, profile.purpose, config, Number(profile.isDefault), stamp];
  if (update) return db.prepare(`UPDATE ai_model_profiles SET provider_id = ?, model = ?, purpose = ?, config_json = ?,
    is_default = ?, updated_at = ? WHERE id = ? AND ${guard} RETURNING ${profileColumns}`).bind(...fields, id, ...parameters);
  return db.prepare(`INSERT INTO ai_model_profiles (id, provider_id, model, purpose, config_json, is_default, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${guard} RETURNING ${profileColumns}`).bind(id, ...fields, ...parameters);
}

function removeUnusedProvider(db, id) {
  return db.prepare(`DELETE FROM ai_providers WHERE changes() = 1 AND id = ?
    AND NOT EXISTS (SELECT 1 FROM ai_model_profiles WHERE provider_id = ai_providers.id) RETURNING id`).bind(id);
}

async function saveAiPlan(ctx, body, id) {
  await requireAdmin(ctx);
  validBody(body, planFields);
  const { db, env, session } = ctx;
  const record = id === undefined ? null : await readAiPlan(db, id, session);
  if (record) checkPlanVersions(record, body);
  else if (body.expectedUpdatedAt !== undefined || body.expectedProviderUpdatedAt !== undefined) throw invalid('New plans do not have versions');
  const name = requiredText(body.name ?? record?.label ?? record?.provider.name, 80, 'plan name');
  const next = providerConfig({ ...body, name }, record?.provider);
  const replacing = !record || !sameDestination(record.provider, next) || record.provider.enabled !== next.enabled || Boolean(body.apiKey);
  const provider = { id: replacing ? `aip_${crypto.randomUUID()}` : record.provider.id, ...next };
  const profile = planProfile(body, provider, record);
  const planId = record?.profile?.id ?? `aim_${crypto.randomUUID()}`;
  const key = await aiPlanKey(env, record, provider, body.apiKey);
  const stamp = updatedStamp(record?.profile?.updatedAt ?? record?.provider.updatedAt);
  const { condition, args } = currentPlanGuard(record);
  const guarded = `${liveAdmin} ${condition}`;
  const parameters = [...guardArgs(session), ...args];
  if (!replacing) {
    const saved = await writePlanProfile(db, planId, profile, name, stamp, guarded, parameters, Boolean(record.profile)).first();
    if (!saved) throw conflict();
    return planDto(await maskProvider(record.row, env), saved);
  }

  // Within the batch, each write is conditional on its predecessor. A failed version/authority check writes neither row.
  const encrypted = await sealProviderKey(env, provider, key);
  const statements = [insertPlanProvider(db, provider, encrypted, stamp, guarded, parameters),
    writePlanProfile(db, planId, profile, name, stamp, 'changes() = 1', [], Boolean(record?.profile))];
  if (record) statements.push(removeUnusedProvider(db, record.provider.id));
  const [providerResult, profileResult] = await db.batch(statements);
  const saved = profileResult.results[0];
  if (!saved) throw conflict();
  return planDto(await maskProvider(providerResult.results[0], env), saved);
}

export const createAiPlan = (ctx, body) => saveAiPlan(ctx, body);
export const updateAiPlan = (ctx, id, body) => saveAiPlan(ctx, body, id);

export async function deleteAiPlan(ctx, id, body) {
  await requireAdmin(ctx);
  validBody(body, planVersionFields);
  const { db, session } = ctx;
  const record = await readAiPlan(db, id, session);
  checkPlanVersions(record, body);
  const { condition, args } = currentPlanGuard(record);
  const parameters = [id, ...guardArgs(session), ...args];
  const guarded = `${liveAdmin} ${condition}`;
  if (!record.profile) {
    const removed = await db.prepare(`DELETE FROM ai_providers WHERE id = ? AND ${guarded} RETURNING id`).bind(...parameters).first();
    if (!removed) throw conflict();
  } else {
    const remove = db.prepare(`DELETE FROM ai_model_profiles WHERE id = ? AND ${guarded}
      AND NOT ${selectedOrLegacyPlan} RETURNING id`).bind(...parameters);
    const [removed] = await db.batch([remove, removeUnusedProvider(db, record.provider.id)]);
    if (!removed.results.length) {
      const assigned = await db.prepare(`SELECT 1 FROM ai_model_profiles WHERE id = ? AND ${guarded}
        AND ${selectedOrLegacyPlan}`).bind(...parameters).first();
      if (assigned) throw planInUse();
      throw conflict();
    }
  }
  return { id, deleted: true };
}

export async function listAiPlanModels(ctx, body, { signal } = {}) {
  await requireAdmin(ctx);
  validBody(body, planModelFields);
  const record = body.id === undefined ? null : await readAiPlan(ctx.db, body.id, ctx.session);
  if (record) checkPlanVersions(record, body);
  else if (body.expectedUpdatedAt !== undefined || body.expectedProviderUpdatedAt !== undefined) throw invalid('New plans do not have versions');
  const provider = providerConfig({ ...body, name: record?.provider.name ?? 'AI' }, record?.provider);
  const key = await aiPlanKey(ctx.env, record, provider, body.apiKey);
  const models = await fetchProviderModels(provider, key, { signal, fetcher: ctx.services?.fetchAi });
  const { condition, args } = currentPlanGuard(record);
  const current = await ctx.db.prepare(`SELECT 1 AS allowed WHERE ${liveAdmin} ${condition}`)
    .bind(...guardArgs(ctx.session), ...args).first();
  if (!current) throw conflict();
  signal?.throwIfAborted();
  return models;
}

async function loadLyricsAi(db, profileId) {
  if (profileId === null) throw unconfigured();
  const selection = profileId === undefined ? 'm.is_default = 1' : 'm.id = ?';
  const parameters = profileId === undefined ? [LYRICS_AI_PURPOSE] : [LYRICS_AI_PURPOSE, validId(profileId)];
  const row = await db.prepare(`SELECT m.model, m.config_json AS model_config,
    p.id, p.name, p.kind, p.base_url, p.config_json, p.api_key_enc, p.api_key_iv, p.updated_at FROM ai_model_profiles m
    JOIN ai_providers p ON p.id = m.provider_id
    WHERE m.purpose = ? AND ${selection} AND p.enabled = 1
      AND p.api_key_enc IS NOT NULL AND p.api_key_iv IS NOT NULL LIMIT 2`).bind(...parameters).all();
  if (row.results.length !== 1) throw unconfigured();
  const selected = row.results[0];
  try {
    const provider = { id: selected.id, ...providerConfig({ name: selected.name, kind: selected.kind,
      baseUrl: selected.base_url, protocol: JSON.parse(selected.config_json).protocol }) };
    const profile = profileConfig({ ...JSON.parse(selected.model_config), model: selected.model }, provider);
    return { selected, provider, profile };
  } catch {
    throw unconfigured();
  }
}

export async function hasLyricsAi({ db, env }, profileId) {
  if (typeof env?.SETUP_SECRET !== 'string' || env.SETUP_SECRET.length < 32) return false;
  try {
    const { selected, provider } = await loadLyricsAi(db, profileId);
    return hasUsableKey(env, provider, selected);
  } catch (error) {
    if (error?.code === 'AI_NOT_CONFIGURED') return false;
    throw error;
  }
}

export async function prepareLyricsAi({ db, env, services }, profileId, { thinkingEnabled = false } = {}) {
  const { selected, provider, profile } = await loadLyricsAi(db, profileId);
  const apiKey = await openProviderKey(env, provider, selected.api_key_enc, selected.api_key_iv);
  const benchmark = env?.LYRIC_AI_BENCHMARK;
  return (_context, input, { signal, timeoutMs, stage } = {}) => {
    signal?.throwIfAborted();
    if (!Array.isArray(input) || !input.length || input.length > 20 || input.some(message =>
      !['system', 'user', 'assistant'].includes(message?.role) || typeof message?.content !== 'string')) throw invalid('Invalid AI lyrics input');
    const messages = input.map(({ role, content }) => ({ role, content }));
    if (new TextEncoder().encode(JSON.stringify(messages)).byteLength > 96 * 1024) throw invalid('AI lyrics input is too large');
    const lyricProfile = provider.kind === 'deepseek' ? { ...profile, enableThinking: thinkingEnabled && stage !== 'detect' } : profile;
    const onTiming = benchmark === 'stream' || benchmark === 'buffered' ? timing =>
      console.info(JSON.stringify({ event: 'lyrics.ai.timing', stage, thinking: lyricProfile.enableThinking, ...timing })) : undefined;
    return requestProviderText(provider, lyricProfile, messages, apiKey, {
      signal, timeoutMs, fetcher: services?.fetchAi, allowStreaming: benchmark !== 'buffered', onTiming,
    });
  };
}
