function bind(loadContent, actions = []) {
  return Object.freeze({
    loadContent,
    start: async host => (await loadContent()).start?.(host),
    async loadAction() {
      const module = await loadContent();
      return typeof module.loadAction === 'function' ? module.loadAction() : module;
    },
    actions: Object.freeze(actions),
  });
}

export const pluginBindings = Object.freeze({
  'ai-gateway': bind(() => import('../../../shared/extensions/web/ai-gateway/client/index.jsx')),
  'lyrics-workbench': bind(() => import('../../../shared/extensions/web/lyrics-workbench/client/index.jsx')),
  'xiaomi-speaker': bind(() => import('../../../shared/extensions/web/xiaomi-speaker/client/index.jsx'), ['output']),
  'youtube-music': bind(() => import('../../../shared/extensions/web/youtube-music/client/index.jsx')),
});
