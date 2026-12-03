import { validatePluginManifests } from './manifest.js';
import aiGateway from '../extensions/web/ai-gateway/manifest.json' with { type: 'json' };
import lyricsWorkbench from '../extensions/web/lyrics-workbench/manifest.json' with { type: 'json' };
import xiaomi from '../extensions/web/xiaomi-speaker/manifest.json' with { type: 'json' };
import youtube from '../extensions/web/youtube-music/manifest.json' with { type: 'json' };

const freeze = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};

export const compiledPluginManifests = freeze(validatePluginManifests([aiGateway, lyricsWorkbench, xiaomi, youtube]));
