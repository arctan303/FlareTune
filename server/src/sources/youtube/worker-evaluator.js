// Loading pattern from the maintained quickjs-emscripten Cloudflare example:
// Wrangler resolves the workerd variant and imports a precompiled
// WebAssembly.Module via CompiledWasm, avoiding dynamic Wasm compilation.
import baseVariant from '@jitl/quickjs-wasmfile-release-sync';
import wasmModule from './vendor/quickjs-release.wasm';
import { newVariant, newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import { evaluatePlayerInEngine, PLAYER_EVALUATOR_LIMITS } from './evaluator-core.js';

const cloudflareVariant = newVariant(baseVariant, { wasmModule });
let enginePromise;

export function ready() {
  if (!enginePromise) {
    enginePromise = newQuickJSWASMModuleFromVariant(cloudflareVariant).catch(error => {
      enginePromise = undefined;
      throw error;
    });
  }
  return enginePromise;
}

export async function evaluatePlayer(data, limits) {
  return evaluatePlayerInEngine(await ready(), data, limits);
}

export { PLAYER_EVALUATOR_LIMITS };
