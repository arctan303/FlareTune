import { createYouTubeSourceProvider, YouTubeError } from './index.js';
import { MEDIA_EPOCH_HEADER, MEDIA_ERROR_HEADER, MEDIA_RUNTIME_ORIGIN } from './media.js';
import { parseAudioQuality } from '../../../../shared/audioQuality.js';

const provider = createYouTubeSourceProvider({ useMediaRuntime: false });

// A private same-Worker binding. The browser session is checked by the caller.
// The object reads the encrypted connection and checks its epoch before using it.
export class YouTubeMediaRuntime {
  constructor(context, env) {
    this.context = { env, executionContext: context };
  }

  async fetch(request) {
    const url = new URL(request.url);
    const id = /^\/audio\/([\w-]{11})$/u.exec(url.pathname)?.[1];
    const epoch = request.headers.get(MEDIA_EPOCH_HEADER);
    if (url.origin !== MEDIA_RUNTIME_ORIGIN || !id || !epoch || epoch.length > 128) {
      return new Response(null, { status: 403 });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405 });
    }
    if (!parseAudioQuality(url.searchParams.get('quality'))) {
      return new Response(null, { status: 400, headers: { [MEDIA_ERROR_HEADER]: 'INVALID_REQUEST' } });
    }
    try {
      return await provider.streamMedia(this.context, id, request, { expectedEpoch: epoch });
    } catch (error) {
      const typed = error instanceof YouTubeError;
      const code = typed ? error.code : 'SOURCE_UNAVAILABLE';
      const status = typed ? error.status : 503;
      return new Response(null, { status, headers: { [MEDIA_ERROR_HEADER]: code } });
    }
  }
}
