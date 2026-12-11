// Generated from the actual host and compiled package selection. No instance credentials.
import { deliveryPluginManifests, compiledPluginSources } from './plugins/delivery.generated.js';
const plugins = Object.freeze(deliveryPluginManifests.map(manifest => Object.freeze({ id: manifest.id, version: manifest.version, manifest, source: compiledPluginSources[manifest.id] })));
export const systemUpdateRuntime = Object.freeze({ ...{
  "version": "1.0.1",
  "sourceDigest": "6d844d0e90b623ac4dad1fb981e94f33d588fd6719de07e804f0ff09abf36451",
  "hostApiVersion": 6
}, plugins });
