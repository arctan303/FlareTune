const userAgent = 'FlareTune/1.0 (https://github.com/arctan303/FlareTune)';

export const artistPhotoSourceHeaders = accept => ({ Accept: accept, 'User-Agent': userAgent });

export async function readArtistPhotoSourceJson(fetcher, base, params, signal) {
  const url = new URL(base);
  url.search = new URLSearchParams(params);
  const response = await fetcher(url, { headers: artistPhotoSourceHeaders('application/json'), redirect: 'manual', signal });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Artist photo source unavailable');
  }
  const maxBytes = 1024 * 1024;
  if (Number(response.headers.get('Content-Length')) > maxBytes) {
    await response.body.cancel().catch(() => {});
    throw new Error('Artist photo source response too large');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let output = '';
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('Artist photo source response too large');
      output += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  return JSON.parse(output + decoder.decode());
}
