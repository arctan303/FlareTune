import { routeFreshRequest } from './instance/freshRouter.js';
export { YouTubeMediaRuntime } from './sources/youtube/runtime.js';

export default {
  async fetch(request, env, context) {
    const response = await routeFreshRequest(request, env, context);
    if (response) return response;
    if (env.ASSETS?.fetch) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  },
};
