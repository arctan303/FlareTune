import { InstanceRequestError } from '../freshAuth.js';
import { readBoundedJson } from '../httpSecurity.js';
import { readDeepSeekStream } from './deepSeekStream.js';

const responseLimit = 512 * 1024;
const streamLimit = 8 * 1024 * 1024;
const fail = (code, status = 502) => new InstanceRequestError(code, status, 'AI provider is unavailable');
const textBlocks = (parts, type) => Array.isArray(parts) ? parts.filter(part => part?.type === type)
  .map(part => typeof part.text === 'string' ? part.text : '').join('') : '';

function protocolRequest(provider, profile, messages) {
  const { model, generationOptions: options, enableThinking } = profile;
  const { protocol, kind } = provider;
  const effort = enableThinking === false ? 'none' : options.reasoningEffort ?? (enableThinking ? 'medium' : undefined);
  const temperature = options.temperature ?? 0.2;
  const openAiReasoning = kind === 'openai' && /^(?:o\d(?:-|$)|gpt-[5-9](?:\.|-|$))/iu.test(model);
  const json = messages.some(({ role, content }) => role === 'system' && /\bjson\b/iu.test(content));
  const system = messages.filter(({ role }) => role === 'system').map(({ content }) => content).join('\n\n');
  const conversation = messages.filter(({ role }) => role !== 'system');

  if (protocol === 'responses') return { path: '/responses', body: {
    model, input: messages, stream: false, store: false,
    ...(!openAiReasoning && { temperature }),
    ...(options.maxOutputTokens && { max_output_tokens: options.maxOutputTokens }),
    ...(effort && { reasoning: { effort } }),
    ...(json && { text: { format: { type: 'json_object' } } }),
  }, read: data => {
    if (data.error || data.status !== 'completed' || !Array.isArray(data.output)
      || data.output.some(item => ['incomplete', 'in_progress'].includes(item?.status))) return '';
    return data.output.filter(item => item?.type === 'message').map(item => textBlocks(item.content, 'output_text')).join('');
  } };

  if (protocol === 'anthropic_messages') {
    const maxTokens = options.maxOutputTokens ?? 4096;
    const body = { model, messages: conversation, stream: false, max_tokens: maxTokens, ...(system && { system }) };
    if (effort === 'none') body.thinking = { type: 'disabled' };
    else if (enableThinking || options.thinkingMode || options.thinkingBudget !== undefined) {
      const legacyModel = /claude-(?:3|(?:opus|sonnet|haiku)-4(?:-(?:[0-5](?:-|$)|\d{8}$)|$))/iu.test(model);
      const mode = options.thinkingMode || (kind === 'deepseek' || legacyModel || options.thinkingBudget !== undefined ? 'enabled' : 'adaptive');
      const budget = options.thinkingBudget ?? 1024;
      if (mode === 'enabled' && (budget < 1024 || budget >= maxTokens)) throw fail('AI_PROFILE_INVALID', 503);
      body.thinking = mode === 'adaptive' ? { type: 'adaptive' } : { type: 'enabled', budget_tokens: budget };
      if (mode === 'adaptive' && effort) body.output_config = { effort };
    }
    if (!body.thinking || body.thinking.type === 'disabled') body.temperature = temperature;
    return { path: '/messages', body, read: data =>
      ['end_turn', 'stop_sequence'].includes(data.stop_reason) ? textBlocks(data.content, 'text') : '' };
  }

  if (protocol === 'gemini_native') {
    const generationConfig = { temperature, ...(options.maxOutputTokens && { maxOutputTokens: options.maxOutputTokens }),
      ...(json && { responseMimeType: 'application/json' }) };
    if (/^gemini-3(?:\.|-)/iu.test(model)) {
      const minimal = /^gemini-3(?:\.(?:1|5|6))?-flash(?:-|$)/iu.test(model);
      const level = effort === 'none' ? (minimal ? 'minimal' : 'low') : effort;
      if (level) generationConfig.thinkingConfig = { thinkingLevel: level };
    } else if (effort === 'none' || options.thinkingBudget !== undefined) {
      generationConfig.thinkingConfig = { thinkingBudget: effort === 'none'
        ? (/^gemini-2\.5-pro/iu.test(model) ? 128 : 0) : options.thinkingBudget };
    }
    const contents = conversation.map(({ role, content }) => ({
      role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }],
    }));
    return { path: `/models/${encodeURIComponent(model)}:generateContent`,
      body: { contents, generationConfig, ...(system && { systemInstruction: { parts: [{ text: system }] } }) },
      read: data => {
        const candidate = data.candidates?.[0];
        return !data.error && (!candidate?.finishReason || candidate.finishReason === 'STOP') && Array.isArray(candidate?.content?.parts)
          ? candidate.content.parts.filter(part => !part?.thought && typeof part?.text === 'string').map(part => part.text).join('') : '';
      } };
  }

  return { path: '/chat/completions', body: { model, messages, stream: false,
    ...(!openAiReasoning && { temperature }),
    ...(options.maxOutputTokens && { [kind === 'deepseek' ? 'max_tokens' : 'max_completion_tokens']: options.maxOutputTokens }),
    ...(kind === 'deepseek' && enableThinking !== undefined
      ? { thinking: { type: enableThinking ? 'enabled' : 'disabled' } } : effort && { reasoning_effort: effort }),
    ...(json && { response_format: { type: 'json_object' } }),
  }, read: data => {
    const choice = data.choices?.[0];
    return !data.error && (!choice?.finish_reason || choice.finish_reason === 'stop') ? choice?.message?.content : '';
  } };
}

async function providerPayload(provider, apiKey, path, {
  method, body, signal, timeoutMs, limit, fetcher = fetch, read = readBoundedJson, accept = 'application/json',
}) {
  const headers = { 'Content-Type': 'application/json', Accept: accept,
    ...(provider.protocol === 'gemini_native' ? { 'x-goog-api-key': apiKey }
      : provider.protocol === 'anthropic_messages' ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
        : { Authorization: `Bearer ${apiKey}` }),
  };
  const deadline = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    signal?.throwIfAborted();
    const response = await fetcher(provider.baseUrl + path, { method, headers,
      ...(body !== undefined && { body: JSON.stringify(body) }), redirect: 'manual', credentials: 'omit',
      signal: requestSignal });
    if (response.status !== 200 || Number(response.headers.get('Content-Length')) > limit) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) throw fail('AI_UPSTREAM_RATE_LIMITED', 429);
      if (response.status === 503) throw fail('AI_UPSTREAM_UNAVAILABLE', 503);
      throw fail('AI_UPSTREAM_FAILURE');
    }
    const payload = await read(response, limit, requestSignal);
    requestSignal.throwIfAborted();
    return payload;
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (deadline.aborted) throw fail('AI_UPSTREAM_TIMEOUT', 504);
    if (error instanceof InstanceRequestError) throw error;
    throw fail('AI_UPSTREAM_FAILURE');
  }
}

export async function requestProviderText(provider, profile, messages, apiKey, {
  signal, timeoutMs, fetcher, allowStreaming = true, onTiming,
} = {}) {
  const { path, body, read } = protocolRequest(provider, profile, messages);
  const stream = allowStreaming && provider.kind === 'deepseek' && provider.protocol === 'chat_completions';
  const started = onTiming ? Date.now() : 0;
  let firstContentMs = null;
  let result = 'ok';
  const request = { method: 'POST', body, signal, fetcher, limit: responseLimit,
    timeoutMs: Number.isSafeInteger(timeoutMs) ? Math.min(120_000, Math.max(1, timeoutMs)) : 75_000 };
  if (stream) {
    body.stream = true;
    request.limit = streamLimit;
    request.accept = 'text/event-stream';
    request.read = async (response, limit, streamSignal) => {
      try {
        return await readDeepSeekStream(response, { limit, signal: streamSignal,
          onContent: onTiming && (() => { firstContentMs = Date.now() - started; }) });
      } catch {
        throw fail('AI_UPSTREAM_INVALID_RESPONSE');
      }
    };
  }
  try {
    const payload = await providerPayload(provider, apiKey, path, request);
    const text = stream ? payload : read(payload);
    if (typeof text !== 'string' || !text.trim() || text.includes(apiKey)) throw fail('AI_UPSTREAM_INVALID_RESPONSE');
    return text;
  } catch (error) {
    result = error instanceof InstanceRequestError ? error.code : 'aborted';
    throw error;
  } finally {
    onTiming?.({ stream, firstContentMs, durationMs: Date.now() - started, result });
  }
}

export async function fetchProviderModels(provider, apiKey, { signal, fetcher } = {}) {
  const payload = await providerPayload(provider, apiKey, '/models', {
    method: 'GET', signal, fetcher, limit: 1024 * 1024, timeoutMs: 10_000,
  });
  const native = provider.protocol === 'gemini_native';
  const items = native ? payload.models : payload.data;
  if (!Array.isArray(items)) throw fail('AI_UPSTREAM_INVALID_RESPONSE');
  const models = new Set();
  for (const item of items) {
    const id = native && typeof item?.name === 'string' ? item.name.replace(/^models\//u, '') : item?.id;
    if (typeof id === 'string' && id.length <= 160 && id.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(id) && !id.includes(apiKey)) {
      models.add(id);
    }
    if (models.size === 501) break;
  }
  return { models: [...models].slice(0, 500), hasMore: models.size > 500 || Boolean(payload.nextPageToken || payload.has_more),
    verifiedCapabilities: false };
}
