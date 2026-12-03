import { fetchProviderModels, requestProviderText } from '../../server/src/instance/ai/transport.js';

const apiKey = 'test-only-key';
const baseUrl = 'https://provider.example';

export default {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const redirect = path.endsWith('redirect');
    try {
      if (path.startsWith('/gemini')) {
        const provider = { kind: 'gemini', protocol: 'gemini_native', baseUrl };
        const profile = { model: redirect ? 'redirect' : 'fixture', generationOptions: {} };
        const text = await requestProviderText(provider, profile, [{ role: 'user', content: 'fixture' }], apiKey);
        return Response.json({ text });
      }
      const provider = { kind: 'openai', protocol: 'chat_completions', baseUrl: redirect ? `${baseUrl}/redirect` : baseUrl };
      return Response.json(await fetchProviderModels(provider, apiKey));
    } catch (error) {
      return Response.json({ error: error.code, message: error.message }, { status: error.status });
    }
  },
};
