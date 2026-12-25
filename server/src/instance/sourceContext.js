import { createLocalSourceProvider } from '../sources/local/index.js';
import { SourceRegistry } from '../sources/registry.js';
import { youtubeSourceProvider } from '../sources/youtube/index.js';
import { createKugouSource } from '../sources/kugou/index.js';

export const localSourceProvider = createLocalSourceProvider();
export const kugouSourceProvider = createKugouSource();
export const defaultSourceRegistry = new SourceRegistry()
  .register(localSourceProvider)
  .register(youtubeSourceProvider)
  .register(kugouSourceProvider);

const youtubeRegistryCache = new WeakMap();

export function resolveRegistry(contextOrRegistry = null) {
  if (!contextOrRegistry) return defaultSourceRegistry;
  if (typeof contextOrRegistry.resolveById === 'function') return contextOrRegistry;
  if (contextOrRegistry.registry && typeof contextOrRegistry.registry.resolveById === 'function') {
    return contextOrRegistry.registry;
  }
  if (contextOrRegistry.youtube) {
    const yt = contextOrRegistry.youtube;
    if (yt === youtubeSourceProvider) return defaultSourceRegistry;
    let cached = youtubeRegistryCache.get(yt);
    if (!cached) {
      const wrapped = {
        ...youtubeSourceProvider,
        ...yt,
        id: yt.id || youtubeSourceProvider.id,
      };
      cached = new SourceRegistry()
        .register(localSourceProvider)
        .register(wrapped)
        .register(kugouSourceProvider);
      youtubeRegistryCache.set(yt, cached);
    }
    return cached;
  }
  return defaultSourceRegistry;
}

export function hasInjectedExternalSource(context) {
  if (!context) return false;
  if (context.registry && typeof context.registry.externalProviders === 'function') {
    return context.registry.externalProviders().length > 0;
  }
  return Boolean(context.youtube);
}

export function resolveUnavailableStates(context, sources) {
  return resolveRegistry(context).resolveUnavailableStates(context, sources);
}

export function artworkFetcherForSource(context, sourceId) {
  if (!context?.services || !sourceId) return undefined;
  return context.services[`${sourceId}ArtworkFetch`]
    ?? (sourceId === 'youtube' ? context.services.youtubeArtworkFetch : undefined);
}
