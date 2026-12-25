import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { BASELINE_STATEMENTS } from '../baseline.generated.js';
import { readLyricPolicy } from '../lyrics/policy.js';
import { readFreshLyricSettings, writeFreshLyricSettings } from '../freshSettings.js';
import { sealProviderKey } from './credentials.js';
import {
  createAiPlan, deleteAiPlan, hasLyricsAi, listAiPlans,
  listAiPlanModels, prepareLyricsAi, updateAiPlan,
} from '../freshAi.js';

const fixtureApiKey = 'fixture-key-only-abcdef';
const messages = [{ role: 'system', content: 'Return a JSON object.' }, { role: 'user', content: 'Translate hello.' }];
const json = value => Response.json(value);
const requestLyricsAi = async (context, input, profileId) => (await prepareLyricsAi(context, profileId))(context, input);
const streamed = text => new Response([
  { choices: [{ index: 0, delta: { content: text }, finish_reason: null }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n',
{ headers: { 'Content-Type': 'text/event-stream' } });

const planVersion = plan => ({ expectedUpdatedAt: plan.updatedAt, expectedProviderUpdatedAt: plan.providerUpdatedAt });
const planInput = { name: 'Development AI', kind: 'custom', protocol: 'chat_completions', baseUrl: 'https://provider.example.com/v1',
  apiKey: fixtureApiKey, model: 'reusable-model', generationOptions: { maxOutputTokens: 1200 }, enableThinking: false };

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  const time = '2026-01-01T00:00:00.000Z';
  const expires = '2099-12-31T00:00:00.000Z';
  for (const role of ['admin', 'member']) {
    sqlite.prepare(`INSERT INTO accounts(account_id,username,display_name,role,created_at,updated_at)
      VALUES (?,?,?,?,?,?)`).run(role, role, role, role, time, time);
    sqlite.prepare(`INSERT INTO account_credentials(account_id,kdf,kdf_iterations,salt,password_hash,updated_at)
      VALUES (?,'fixture',1,'salt','hash',?)`).run(role, time);
    sqlite.prepare(`INSERT INTO account_sessions(token_hash,account_id,mode,created_at,expires_at)
      VALUES (?,?,'normal',?,?)`).run(role + 'token', role, time, expires);
  }
  const db = {
    prepare(sql) {
      return { bind(...params) {
        const statement = sqlite.prepare(sql);
        return {
          first: () => { db.before?.(sql); return Promise.resolve(statement.get(...params)); },
          all: () => { db.before?.(sql); return Promise.resolve({ results: statement.all(...params) }); },
        };
      }, first: () => Promise.resolve(sqlite.prepare(sql).get()),
      all: () => Promise.resolve({ results: sqlite.prepare(sql).all() }) };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.all());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const env = { SETUP_SECRET: 'fixture-unique-native-ai-setup-secret-test' };
  const context = role => ({ db, env, session: { mode: 'normal', tokenHash: role + 'token', account: { accountId: role, role } } });
  return { sqlite, admin: context('admin'), member: context('member') };
}

async function seedLegacyProvider(sqlite, env, { id, name, kind = 'deepseek', protocol = 'chat_completions',
  baseUrl = 'https://api.deepseek.com', enabled = 1, updatedAt = '2026-01-01T00:00:01.000Z' }) {
  const { cipher, iv } = await sealProviderKey(env, { id, kind, protocol, baseUrl }, fixtureApiKey);
  sqlite.prepare(`INSERT INTO ai_providers (id, name, kind, base_url, api_key_enc, api_key_iv, config_json, enabled, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, name, kind, baseUrl, cipher, iv, JSON.stringify({ protocol }), enabled, updatedAt);
  return { id, updatedAt };
}

function seedLegacyProfile(sqlite, { id, providerId, model, isDefault = 0, config = {}, updatedAt = '2026-01-01T00:00:02.000Z' }) {
  sqlite.prepare(`INSERT INTO ai_model_profiles (id, provider_id, model, purpose, config_json, is_default, updated_at)
    VALUES (?, ?, ?, 'lyrics_translation', ?, ?, ?)`)
    .run(id, providerId, model, JSON.stringify(config), isDefault, updatedAt);
  return { id, updatedAt };
}

test('native AI plan writes are authorized and masked, preserve unchanged credentials, and bind keys to their destination', async t => {
  const { sqlite, admin, member } = fixture(t);
  const input = { name: 'Gateway', kind: 'custom', protocol: 'chat_completions',
    baseUrl: 'https://api.example.com/v1/', model: 'gpt-example', apiKey: fixtureApiKey };
  await assert.rejects(() => listAiPlans(member), { code: 'FORBIDDEN' });
  await assert.rejects(() => createAiPlan({ ...member, session: { ...member.session,
    account: { ...member.session.account, role: 'admin' } } }, input), { code: 'FORBIDDEN' });
  await assert.rejects(() => createAiPlan(admin, { ...input, baseUrl: 'https://127.0.0.1/v1' }), { code: 'INVALID_REQUEST' });
  const plan = await createAiPlan(admin, input);
  assert.equal(plan.baseUrl, 'https://api.example.com/v1');
  assert.equal(plan.hasKey, true);
  assert.equal(plan.needsKey, false);
  assert.deepEqual(await listAiPlans(admin), [plan]);
  const storedKey = () => sqlite.prepare(`SELECT p.api_key_enc FROM ai_providers p
    JOIN ai_model_profiles m ON m.provider_id = p.id WHERE m.id = ?`).get(plan.id).api_key_enc;
  const sealed = storedKey();
  assert.ok(sealed && !sealed.includes(fixtureApiKey));
  const renamed = await updateAiPlan(admin, plan.id, { name: 'Renamed', apiKey: '', ...planVersion(plan) });
  assert.equal(storedKey(), sealed);
  assert.notEqual(renamed.updatedAt, plan.updatedAt);
  await assert.rejects(() => deleteAiPlan(admin, plan.id, planVersion(plan)), { code: 'CONFLICT' });
  await assert.rejects(() => updateAiPlan(admin, plan.id, {
    baseUrl: 'https://api.example.net/v1', ...planVersion(renamed),
  }), { code: 'INVALID_REQUEST' });
  const switched = await updateAiPlan(admin, plan.id, {
    baseUrl: 'https://api.example.net/v1', apiKey: fixtureApiKey, ...planVersion(renamed),
  });
  assert.notEqual(storedKey(), sealed);
  await deleteAiPlan(admin, plan.id, planVersion(switched));
  assert.deepEqual(await listAiPlans(admin), []);
});

test('rotating the instance secret makes an encrypted plan unready until the administrator enters a new key', async t => {
  const { admin } = fixture(t);
  const plan = await createAiPlan(admin, { name: 'Gateway', kind: 'openai', model: 'gpt-example', apiKey: fixtureApiKey });
  assert.equal(await hasLyricsAi(admin, plan.id), true);
  const rotated = { ...admin, env: { SETUP_SECRET: 'different-native-ai-installation-secret-test' } };
  const [masked] = await listAiPlans(rotated);
  assert.equal(masked.hasKey, false);
  assert.equal(masked.needsKey, true);
  assert.equal(await hasLyricsAi(rotated, plan.id), false);
  await assert.rejects(() => requestLyricsAi(rotated, messages, plan.id), { code: 'AI_CREDENTIAL_UNAVAILABLE' });
  const repaired = await updateAiPlan(rotated, plan.id, { apiKey: fixtureApiKey, ...planVersion(plan) });
  assert.equal(repaired.hasKey, true);
  assert.equal(repaired.needsKey, false);
  assert.equal(await hasLyricsAi(rotated, plan.id), true);
});

test('lyrics calls each configured protocol using only its server-held key and validated endpoint', async t => {
  const protocols = [
    ['chat_completions', '/chat/completions', 'Authorization', `Bearer ${fixtureApiKey}`,
      { choices: [{ finish_reason: 'stop', message: { content: 'hello' } }] }],
    ['responses', '/responses', 'Authorization', `Bearer ${fixtureApiKey}`,
      { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'hello' }] }] }],
    ['anthropic_messages', '/messages', 'x-api-key', fixtureApiKey,
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'hello' }] }],
    ['gemini_native', '/models/model-example:generateContent', 'x-goog-api-key', fixtureApiKey,
      { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'private reasoning', thought: true }, { text: 'hello' }] } }] }],
  ];
  for (const [protocol, suffix, header, expectedHeader, sample] of protocols) {
    await t.test(protocol, async subtest => {
      const { admin } = fixture(subtest);
      const plan = await createAiPlan(admin, { name: protocol, kind: 'custom', protocol,
        baseUrl: 'https://api.example.com/v1', model: 'model-example', apiKey: fixtureApiKey });
      let calls = 0;
      const transport = { ...admin, services: { fetchAi: async (url, init) => {
        calls++;
        assert.equal(url, 'https://api.example.com/v1' + suffix);
        assert.equal(new Headers(init.headers).get(header), expectedHeader);
        assert.equal(new Headers(init.headers).has('Cookie'), false);
        assert.equal(init.redirect, 'manual');
        assert.equal(init.credentials, 'omit');
        assert.match(init.body, /Translate hello\./u);
        return json(sample);
      } } };
      assert.equal(await requestLyricsAi(transport, messages, plan.id), 'hello');
      assert.equal(calls, 1);
      await updateAiPlan(admin, plan.id, { enabled: false, ...planVersion(plan) });
      await assert.rejects(() => requestLyricsAi(transport, messages, plan.id), { code: 'AI_NOT_CONFIGURED' });
      assert.equal(calls, 1);
    });
  }
});

test('lyrics rejects redirects, masks upstream failures and keeps the accepted provider for one completion', async t => {
  const { sqlite, admin } = fixture(t);
  const plan = await createAiPlan(admin, { name: 'Gateway', kind: 'openai', model: 'gpt-example', apiKey: fixtureApiKey });
  let calls = 0;
  const request = fetchAi => requestLyricsAi({ ...admin, services: { fetchAi } }, messages, plan.id);
  await assert.rejects(() => request(async () => {
    calls++;
    return new Response(fixtureApiKey, { status: 302, headers: { Location: 'https://elsewhere.example.com/' } });
  }), error => error.code === 'AI_UPSTREAM_FAILURE' && !error.message.includes(fixtureApiKey));
  assert.equal(calls, 1);
  await assert.rejects(() => request(async () => new Response(fixtureApiKey, { status: 429 })),
    error => error.code === 'AI_UPSTREAM_RATE_LIMITED' && !error.message.includes(fixtureApiKey));
  await assert.rejects(() => request(async () => json({ status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: fixtureApiKey }] }] })),
  { code: 'AI_UPSTREAM_INVALID_RESPONSE' });
  const context = { ...admin, services: { fetchAi: async () => {
    return json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'hello' }] }] });
  } } };
  const complete = await prepareLyricsAi(context, plan.id);
  const disabled = await updateAiPlan(admin, plan.id, { enabled: false, ...planVersion(plan) });
  assert.equal(await complete(context, messages), 'hello');
  await assert.rejects(() => prepareLyricsAi(context, plan.id), { code: 'AI_NOT_CONFIGURED' });
  const providerId = sqlite.prepare('SELECT provider_id FROM ai_model_profiles WHERE id = ?').get(disabled.id).provider_id;
  sqlite.prepare('UPDATE ai_providers SET enabled=1, base_url=? WHERE id=?').run('https://other.example.com/v1', providerId);
  await assert.rejects(() => request(async () => assert.fail('Unbound credential was used')), { code: 'AI_CREDENTIAL_UNAVAILABLE' });
});

test('the DeepSeek preset uses its implicit destination, exact configured model and stored key in both requests', async t => {
  const { admin } = fixture(t);
  const plan = await createAiPlan(admin, { name: 'DeepSeek preset', kind: 'deepseek', apiKey: fixtureApiKey,
    model: 'deepseek-chat', generationOptions: { maxOutputTokens: 1200 } });
  assert.equal(plan.protocol, 'chat_completions');
  assert.equal(plan.baseUrl, 'https://api.deepseek.com');
  let calls = 0;
  const fetchAi = async (url, init) => {
    calls++;
    assert.equal(new Headers(init.headers).get('Authorization'), `Bearer ${fixtureApiKey}`);
    assert.equal(init.redirect, 'manual');
    if (url === 'https://api.deepseek.com/models') {
      assert.equal(init.method, 'GET');
      assert.equal(init.body, undefined);
      return json({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-chat' }, { id: fixtureApiKey }, { id: 'bad\nvalue' }] });
    }
    assert.equal(url, 'https://api.deepseek.com/chat/completions');
    const body = JSON.parse(init.body);
    assert.equal(init.method, 'POST');
    assert.equal(body.model, 'deepseek-chat');
    assert.equal(body.max_tokens, 1200);
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.equal(body.stream, true);
    assert.equal(new Headers(init.headers).get('Accept'), 'text/event-stream');
    return streamed('translated result');
  };
  const transport = { ...admin, services: { fetchAi } };
  assert.deepEqual(await listAiPlanModels(transport, { id: plan.id, ...planVersion(plan), apiKey: '' }), {
    models: ['deepseek-chat'], hasMore: false, verifiedCapabilities: false,
  });
  assert.equal(await requestLyricsAi(transport, messages, plan.id), 'translated result');
  assert.equal(calls, 2);
});

test('DeepSeek streams both lyric thinking modes and uses the lyric setting instead of the AI profile', async t => {
  const { admin } = fixture(t);
  const plan = await createAiPlan(admin, { name: 'DeepSeek lyrics', kind: 'deepseek', apiKey: fixtureApiKey,
    model: 'deepseek-flash', enableThinking: true });
  let sent;
  const context = { ...admin, services: { fetchAi: async (_url, init) => {
    sent = JSON.parse(init.body);
    return streamed('translated result');
  } } };
  for (const scenario of [
    { label: 'unspecified', thinking: 'disabled' },
    { label: 'lyric setting on', thinkingEnabled: true, stage: 'translate', thinking: 'enabled' },
    { label: 'lyric setting off', thinkingEnabled: false, stage: 'translate', thinking: 'disabled' },
    { label: 'language detection', thinkingEnabled: true, stage: 'detect', thinking: 'disabled' },
  ]) {
    const complete = await prepareLyricsAi(context, plan.id, { thinkingEnabled: scenario.thinkingEnabled });
    assert.equal(await complete(context, messages, { stage: scenario.stage }), 'translated result');
    assert.equal(sent.thinking?.type, scenario.thinking, scenario.label);
    assert.equal(sent.stream, true, scenario.label);
  }
});

test('instance Chinese display policy validates, survives legacy saves and respects revisions', async t => {
  const { admin } = fixture(t);
  const value = { onlineEnabled: true, completionEnabled: true, targetLanguage: 'ja' };
  const save = (patch, expectedRevision) => writeFreshLyricSettings(admin.db, admin.session,
    { value: { ...value, ...patch }, expectedRevision });
  assert.equal((await readFreshLyricSettings(admin.db)).value.chineseScript, 'original');
  for (const chineseScript of [null, 'zh', true, ['simplified']]) {
    await assert.rejects(() => save({ chineseScript }, 0), { code: 'INVALID_REQUEST' });
  }
  await save({ chineseScript: 'simplified' }, 0);
  await assert.rejects(() => save({ chineseScript: 'traditional' }, 0), { code: 'CONFLICT' });
  await save({}, 1);
  assert.equal((await readLyricPolicy(admin.db)).chineseScript, 'simplified');
  await save({ chineseScript: 'traditional' }, 2);
  assert.equal((await readLyricPolicy(admin.db)).chineseScript, 'traditional');
  await save({ chineseScript: 'original' }, 3);
  const policy = await readLyricPolicy(admin.db);
  assert.equal(policy.chineseScript, 'original');
  assert.equal(policy.targetLanguage, 'ja');
});

test('the lyric thinking setting defaults to off and is preserved when older callers save settings', async t => {
  const { admin } = fixture(t);
  const value = { onlineEnabled: true, completionEnabled: true, targetLanguage: 'zh' };
  assert.equal((await readFreshLyricSettings(admin.db)).value.thinkingEnabled, false);
  await assert.rejects(() => writeFreshLyricSettings(admin.db, admin.session,
    { value: { ...value, thinkingEnabled: 'true' }, expectedRevision: 0 }), { code: 'INVALID_REQUEST' });
  const enabled = await writeFreshLyricSettings(admin.db, admin.session,
    { value: { ...value, thinkingEnabled: true }, expectedRevision: 0 });
  assert.equal(enabled.value.thinkingEnabled, true);
  await writeFreshLyricSettings(admin.db, admin.session, { value, expectedRevision: enabled.revision });
  assert.equal((await readFreshLyricSettings(admin.db)).value.thinkingEnabled, true);
});

test('unified plans project existing records, complete provider-only drafts, and preserve old and explicit lyric selections', async t => {
  const { sqlite, admin, member } = fixture(t);
  const legacyProvider = await seedLegacyProvider(sqlite, admin.env, { id: 'aip_legacy_1', name: 'Existing' });
  const legacy = seedLegacyProfile(sqlite, { id: 'aim_legacy_1', providerId: legacyProvider.id, model: 'deepseek-chat', isDefault: 1 });
  const orphan = await seedLegacyProvider(sqlite, admin.env, { id: 'aip_orphan_1', name: 'Unfinished' });
  const plans = await listAiPlans(admin);
  assert.deepEqual(plans.map(({ id, name, model, isDefault }) => [id, name, model, isDefault]), [
    [legacy.id, 'Existing', 'deepseek-chat', true], [orphan.id, 'Unfinished', '', false],
  ]);
  assert.doesNotMatch(JSON.stringify(plans), /api_key_enc|api_key_iv|fixture-key-only/);
  await assert.rejects(() => listAiPlans(member), { code: 'FORBIDDEN' });
  await assert.rejects(() => createAiPlan(member, planInput), { code: 'FORBIDDEN' });
  await assert.rejects(() => createAiPlan(admin, { ...planInput, model: ' ' }), { code: 'INVALID_REQUEST' });

  const completed = await updateAiPlan(admin, orphan.id, { ...planVersion(plans[1]), name: 'Other feature', model: 'other-model' });
  assert.notEqual(completed.id, orphan.id);
  assert.equal(completed.name, 'Other feature');
  assert.equal(completed.providerUpdatedAt, orphan.updatedAt);
  const next = await createAiPlan(admin, planInput);
  assert.equal(next.hasKey, true);
  assert.equal(next.model, planInput.model);
  assert.equal(next.isDefault, false);
  const counts = () => ['ai_providers', 'ai_model_profiles'].map(table => sqlite.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n);
  assert.deepEqual(counts(), [3, 3]);
  const usedModels = [];
  const context = { ...member, services: { fetchAi: async (_url, init) => {
    const body = JSON.parse(init.body);
    usedModels.push(body.model);
    return body.stream ? streamed('ok') : json({ choices: [{ message: { content: 'ok' } }] });
  } } };
  await (await prepareLyricsAi(context))(context, messages);
  await (await prepareLyricsAi(context, next.id))(context, messages);
  assert.deepEqual(usedModels, ['deepseek-chat', 'reusable-model']);
  assert.equal(await hasLyricsAi(context, null), false);
  assert.equal(await hasLyricsAi(context, next.id), true);
  await assert.rejects(() => prepareLyricsAi(context, null), { code: 'AI_NOT_CONFIGURED' });
  await assert.rejects(() => deleteAiPlan(admin, legacy.id, planVersion(plans[0])), { code: 'AI_PLAN_IN_USE' });
  await writeFreshLyricSettings(admin.db, admin.session, { value: { onlineEnabled: true, completionEnabled: true,
    targetLanguage: 'zh', aiProfileId: null }, expectedRevision: 0 });
  assert.equal((await deleteAiPlan(admin, legacy.id, planVersion(plans[0]))).deleted, true);
});

test('editing one shared plan keeps the other plan and its ciphertext intact, with two version guards', async t => {
  const { sqlite, admin } = fixture(t);
  const { name, kind, protocol, baseUrl } = planInput;
  const provider = await seedLegacyProvider(sqlite, admin.env, { id: 'aip_shared_1', name, kind, protocol, baseUrl });
  const shared = seedLegacyProfile(sqlite, { id: 'aim_shared_1', providerId: provider.id, model: 'second model', isDefault: 1 });
  const first = seedLegacyProfile(sqlite, { id: 'aim_first_1', providerId: provider.id, model: 'first model',
    config: { generationOptions: { maxOutputTokens: 2048 } } });
  const row = id => sqlite.prepare('SELECT * FROM ai_providers WHERE id = ?').get(id);
  const before = row(provider.id);
  const old = (await listAiPlans(admin)).find(plan => plan.id === first.id);
  const edit = await updateAiPlan(admin, first.id, { ...planVersion(old), name: 'Independent title', model: 'new model', apiKey: '' });
  assert.deepEqual(row(provider.id), before);
  assert.equal(edit.providerUpdatedAt, provider.updatedAt);
  assert.deepEqual(edit.generationOptions, { maxOutputTokens: 2048 });
  await assert.rejects(() => updateAiPlan(admin, first.id, { ...planVersion(old), model: 'stale' }), { code: 'CONFLICT' });
  await assert.rejects(() => updateAiPlan(admin, first.id, { ...planVersion(edit), baseUrl: 'https://changed.example.com' }), { code: 'INVALID_REQUEST' });
  const disabled = await updateAiPlan(admin, first.id, { ...planVersion(edit), enabled: false, apiKey: '' });
  assert.equal(disabled.hasKey, true, 'same-destination copied key remains decryptable under its new provider ID');
  assert.equal(disabled.enabled, false);
  assert.deepEqual(row(provider.id), before);
  assert.equal(await hasLyricsAi(admin, shared.id), true);
  assert.equal(await hasLyricsAi(admin, first.id), false);
});

test('a failed AI plan write cannot leave an orphan, and deleting a selected plan is denied', async t => {
  const { sqlite, admin } = fixture(t);
  const count = table => sqlite.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
  admin.db.before = sql => {
    if (sql.startsWith('INSERT INTO ai_model_profiles')) throw new Error('Fixture late profile failure');
  };
  await assert.rejects(() => createAiPlan(admin, planInput), /Fixture late profile failure/);
  assert.equal(count('ai_providers'), 0);
  admin.db.before = null;
  const plan = await createAiPlan(admin, planInput);
  admin.db.before = sql => {
    if (!sql.startsWith('DELETE FROM ai_model_profiles')) return;
    sqlite.prepare("INSERT OR IGNORE INTO instance_settings (key,value_json,revision,updated_at,updated_by) VALUES ('lyrics.ai',?,1,?,'admin')")
      .run(JSON.stringify({ aiProfileId: plan.id }), plan.updatedAt);
  };
  await assert.rejects(() => deleteAiPlan(admin, plan.id, planVersion(plan)), { code: 'AI_PLAN_IN_USE' });
  assert.equal(count('ai_providers'), 1);
  assert.equal(count('ai_model_profiles'), 1);
  sqlite.prepare("UPDATE instance_settings SET value_json = '{\"aiProfileId\":null}' WHERE key = 'lyrics.ai'").run();
  assert.deepEqual(await deleteAiPlan(admin, plan.id, planVersion(plan)), { id: plan.id, deleted: true });
  assert.equal(count('ai_providers'), 0);
});

test('model discovery works before saving and forwards a saved key only to its unchanged destination', async t => {
  const { sqlite, admin, member } = fixture(t);
  let calls = 0;
  const context = { ...admin, services: { fetchAi: async (url, init) => {
    calls++;
    assert.equal(url, 'https://provider.example.com/v1/models');
    assert.equal(new Headers(init.headers).get('Authorization'), `Bearer ${fixtureApiKey}`);
    assert.equal(init.redirect, 'manual');
    return json({ data: [{ id: 'model-from-provider' }, { id: fixtureApiKey }] });
  } } };
  const { kind, protocol, baseUrl, apiKey } = planInput;
  const fields = { kind, protocol, baseUrl, apiKey };
  await assert.rejects(() => listAiPlanModels(member, fields), { code: 'FORBIDDEN' });
  await assert.rejects(() => listAiPlanModels(context, { ...fields, baseUrl: 'https://127.0.0.1' }), { code: 'INVALID_REQUEST' });
  assert.deepEqual((await listAiPlanModels(context, fields)).models, ['model-from-provider']);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM ai_providers').get().n, 0);
  const plan = await createAiPlan(admin, planInput);
  const saved = { id: plan.id, ...planVersion(plan), apiKey: '' };
  assert.deepEqual((await listAiPlanModels(context, saved)).models, ['model-from-provider']);
  await assert.rejects(() => listAiPlanModels(context, { ...saved, baseUrl: 'https://changed.example.com' }), { code: 'INVALID_REQUEST' });
  await assert.rejects(() => listAiPlanModels({ ...admin, services: { fetchAi: async () => {
    sqlite.prepare("UPDATE account_sessions SET revoked_at = '2026-01-01' WHERE account_id = 'admin'").run();
    return json({ data: [{ id: 'model-from-provider' }] });
  } } }, saved), { code: 'CONFLICT' });
  assert.equal(calls, 2);
});
