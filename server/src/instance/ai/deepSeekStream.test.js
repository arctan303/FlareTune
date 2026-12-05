import assert from 'node:assert/strict';
import test from 'node:test';
import { readDeepSeekStream } from './deepSeekStream.js';

const encoder = new TextEncoder();
const event = (delta, finish = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\r\n\r\n`;
const done = 'data: [DONE]\r\n\r\n';
const options = { limit: 16 * 1024 };

test('DeepSeek SSE assembles split UTF-8 and CRLF, ignores reasoning and reports first final content once', async () => {
  const bytes = encoder.encode(': keep-alive\r\n\r\n' + event({ role: 'assistant', reasoning_content: 'hidden' })
    + event({ content: ' ' }) + 'data: {"choices": [\r\ndata: {"index":0,"delta":{"content":"你"}}]}\r\n\r\n'
    + event({ content: '好' }, 'stop') + 'data: {"choices":[],"usage":{}}\r\n\r\n' + done);
  let offset = 0;
  let notified = 0;
  let notifiedAt = 0;
  let cancelled = false;
  const response = new Response(new ReadableStream({
    pull(controller) {
      if (offset < bytes.length) controller.enqueue(bytes.subarray(offset, ++offset));
    },
    cancel() { cancelled = true; return new Promise(() => {}); },
  }));

  const result = await readDeepSeekStream(response, { ...options, onContent() { notified++; notifiedAt = offset; } });
  assert.equal(result, ' 你好');
  assert.equal(notified, 1);
  assert.ok(notifiedAt < bytes.length);
  assert.equal(cancelled, true);
});

test('DeepSeek SSE rejects malformed JSON, error events, non-stop finishes and incomplete responses', async t => {
  for (const [label, body] of [
    ['invalid JSON', 'data: {"secret":"upstream detail"\n\n' + done],
    ['upstream error event', 'event: error\ndata: {"private":"upstream detail"}\n\n' + done],
    ['non-stop finish', event({ content: 'partial' }, 'length') + done],
    ['missing stop', event({ content: 'partial' }) + done],
    ['missing DONE', event({ content: 'partial' }, 'stop')],
    ['unfinished DONE event', event({ content: 'partial' }, 'stop') + 'data: [DONE]\r\n'],
    ['no final content', event({ reasoning_content: 'hidden' }, 'stop') + done],
  ]) {
    await t.test(label, () => assert.rejects(readDeepSeekStream(new Response(body), options), {
      name: 'TypeError', message: 'Invalid DeepSeek event stream',
    }));
  }
});

test('DeepSeek SSE enforces the raw byte bound and cancels before processing oversized chunks', async () => {
  let cancelled = false;
  let notified = false;
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode(event({ content: '你' }, 'stop') + done)); },
    cancel() { cancelled = true; },
  }));
  await assert.rejects(readDeepSeekStream(response, { limit: 25, onContent() { notified = true; } }), TypeError);
  assert.equal(notified, false);
  assert.equal(cancelled, true);
});

test('DeepSeek SSE aborts an outstanding body read without waiting for upstream cancellation', { timeout: 1000 }, async () => {
  const controller = new AbortController();
  const reason = new Error('timed out');
  let cancelled = false;
  const response = new Response(new ReadableStream({
    cancel() { cancelled = true; return new Promise(() => {}); },
  }));
  const pending = readDeepSeekStream(response, { ...options, signal: controller.signal });
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.equal(cancelled, true);
});
