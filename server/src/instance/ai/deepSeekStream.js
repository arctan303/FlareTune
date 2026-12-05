const invalidStream = () => new TypeError('Invalid DeepSeek event stream');

export async function readDeepSeekStream(response, { limit, signal, onContent }) {
  if (!response.body || !Number.isSafeInteger(limit) || limit < 1) throw invalidStream();
  signal?.throwIfAborted();

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });

  const content = [];
  let bytes = 0;
  let line = '';
  let previousCarriageReturn = false;
  let eventName = '';
  let data = [];
  let finished = false;
  let hasContent = false;

  function consumeLine(value) {
    if (value) {
      if (value.startsWith('data:')) data.push(value.slice(5).replace(/^ /u, ''));
      else if (value.startsWith('event:')) eventName = value.slice(6).trim();
      return false;
    }
    if (eventName === 'error') throw invalidStream();
    eventName = '';
    if (!data.length) return false;
    const payload = data.join('\n');
    data = [];
    if (payload === '[DONE]') {
      if (!finished || !hasContent) throw invalidStream();
      return true;
    }

    let event;
    try { event = JSON.parse(payload); }
    catch { throw invalidStream(); }
    if (event?.error || !Array.isArray(event?.choices)) throw invalidStream();
    const choice = event.choices.find(item => item?.index === 0)
      ?? (event.choices.length === 1 && event.choices[0]?.index === undefined ? event.choices[0] : null);
    if (!choice) return false;
    if (typeof choice !== 'object' || (choice.delta != null && typeof choice.delta !== 'object')) throw invalidStream();
    const text = choice.delta?.content;
    if (text != null && typeof text !== 'string') throw invalidStream();
    if (text) {
      if (finished) throw invalidStream();
      content.push(text);
      if (!hasContent && text.trim()) {
        hasContent = true;
        onContent?.();
      }
    }
    if (choice.finish_reason != null) {
      if (choice.finish_reason !== 'stop') throw invalidStream();
      finished = true;
    }
    return false;
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) throw invalidStream();
      bytes += value.byteLength;
      if (bytes > limit) throw invalidStream();
      const chunk = decoder.decode(value, { stream: true });
      if (!chunk) continue;
      const offset = previousCarriageReturn && chunk.startsWith('\n') ? 1 : 0;
      previousCarriageReturn = chunk.endsWith('\r');
      const text = chunk.slice(offset);
      let start = 0;
      for (const match of text.matchAll(/\r\n|\r|\n/gu)) {
        if (consumeLine(line + text.slice(start, match.index))) return content.join('');
        line = '';
        start = match.index + match[0].length;
      }
      line += text.slice(start);
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
