import { DEFAULT_LYRIC_SOURCES, normalizeLyricChannels } from '../../../shared/lyricSources.js';
import { createLyricSourceLoader, LyricSearchShapeError, LyricSourceError } from './lyricSourceLoader.js';
import { createLyricRequestBudget } from './lyricRequestBudget.js';
import { createLyricDocument } from '../utils/lyricDocument.js';

function adapterConfig(source) {
  if (source.id === 'lrclib') return DEFAULT_LYRIC_SOURCES;
  const { enabled, searchUrl, downloadUrl, translationLanguage } = source;
  const config = { enabled, searchUrl, downloadUrl, translationLanguage };
  return source.protocol === 'auto' ? { custom_krc: config, custom_lrc: config } : { [source.protocol]: config };
}

// These known HTTPS routes accept the legacy query directly and return an
// ambiguous parameter error for the token-based query.
function defaultProtocol(source) {
  if (source.protocol !== 'auto') return source.protocol;
  const url = new URL(source.searchUrl);
  return url.origin === 'https://music.163.com' && ['/api/search/get', '/api/search/get/web'].includes(url.pathname)
    ? 'custom_lrc' : 'auto';
}

// Each configured source owns an adapter (including its circuit state).
// Protocol IDs stay inside the adapter; callers and persisted documents use
// stable source IDs, even when multiple services use the same protocol.
export function createNamedLyricSourceLoader({ channels, ...options }) {
  const config = normalizeLyricChannels(channels);
  const entries = [...config.sources, { id: 'lrclib', name: 'LRCLIB', protocol: 'lrclib', enabled: true }];
  const adapters = new Map(entries.filter(source => source.enabled).map(source => [source.id, {
    source,
    protocol: defaultProtocol(source),
    loader: createLyricSourceLoader({ ...options, sources: adapterConfig(source) }),
  }]));
  const enabledSources = [...adapters.keys()];
  const sourceDetails = [...adapters.values()].map(({ source }) => ({ id: source.id, name: source.name }));
  const documentFor = (source, document) => document && createLyricDocument({ ...document, source });
  async function sourceRequest(id, request) {
    try { return await request(); }
    catch (error) {
      if (error instanceof LyricSourceError) throw new LyricSourceError(error.kind, id, error.stage, 'Lyric source request failed', {
        cause: error, retryAfterSeconds: error.retryAfterSeconds,
      });
      throw error;
    }
  }
  async function call(id, method, song, options = {}) {
    const entry = adapters.get(id);
    if (!entry) throw new LyricSourceError('unavailable', id, 'config', 'Lyric source is disabled or removed');
    const { loader, protocol } = entry;
    return sourceRequest(id, async () => {
      if (protocol !== 'auto') return loader[method](protocol, song, options);
      const scoped = { ...options, requestBudget: options.requestBudget ?? createLyricRequestBudget() };
      try { return await loader[method]('custom_krc', song, scoped); }
      catch (error) {
        if (!(error instanceof LyricSearchShapeError) || scoped.signal?.aborted) throw error;
        return loader[method]('custom_lrc', song, scoped);
      }
    });
  }
  const fetchSourceDocument = async (id, song, options = {}) => documentFor(id,
    await call(id, 'fetchSourceDocument', song, { ...options,
      ...(options.onAutomaticCandidate ? { onAutomaticCandidate: candidate => options.onAutomaticCandidate({ ...candidate, source: id }) } : {}),
    }));
  return {
    enabledSources, sourceDetails, fetchSourceDocument,
    listSourceCandidates: async (id, song, options) => (await call(id, 'listSourceCandidates', song, options))
      .map(candidate => ({ ...candidate, source: id })),
    fetchSourceAuditEvidence: async (id, song, options) => {
      const evidence = await call(id, 'fetchSourceAuditEvidence', song, options);
      return { ...evidence, document: documentFor(id, evidence.document),
        candidates: evidence.candidates.map(candidate => ({ ...candidate, source: id })) };
    },
    createCandidateInspectionSnapshot: async (id, song, options) => {
      const snapshot = await call(id, 'createCandidateInspectionSnapshot', song, options);
      return { providerLyricIds: snapshot.providerLyricIds,
        loadDocument: async (...args) => documentFor(id, await sourceRequest(id, () => snapshot.loadDocument(...args))) };
    },
  };
}
