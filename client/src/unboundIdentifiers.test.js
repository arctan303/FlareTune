import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';
import traverseMod from '@babel/traverse';

const traverse = traverseMod.default || traverseMod;
const srcRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(srcRoot, '../..');

const ALLOWED_GLOBALS = new Set([
  'window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage',
  'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback',
  'fetch', 'Request', 'Response', 'Headers', 'URL', 'URLSearchParams', 'FormData', 'Blob',
  'File', 'FileReader', 'AbortController', 'AbortSignal', 'CustomEvent', 'Event', 'EventTarget',
  'Image', 'Audio', 'AudioContext', 'webkitAudioContext', 'ResizeObserver', 'IntersectionObserver',
  'MutationObserver', 'PerformanceObserver', 'performance', 'crypto', 'TextEncoder', 'TextDecoder',
  'atob', 'btoa', 'structuredClone', 'queueMicrotask', 'matchMedia', 'getComputedStyle',
  'HTMLElement', 'Element', 'Node', 'DOMException', 'MediaMetadata', 'Intl', 'Math', 'Date',
  'JSON', 'Object', 'Array', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise', 'Symbol', 'BigInt',
  'Number', 'String', 'Boolean', 'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError',
  'ReferenceError', 'URIError', 'Function', 'Proxy', 'Reflect', 'Uint8Array', 'Int8Array',
  'Uint16Array', 'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array', 'ArrayBuffer',
  'DataView', 'SharedArrayBuffer', 'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'undefined', 'NaN',
  'Infinity', 'globalThis', 'self', 'confirm', 'alert', 'prompt', 'CSS', 'Worker',
  'MessageChannel', 'BroadcastChannel', 'ReadableStream', 'WritableStream', 'TransformStream',
  'CompressionStream', 'DecompressionStream', 'React', 'arguments', 'import', 'screen',
  'devicePixelRatio', 'visualViewport', 'scrollTo', 'scrollBy', 'open', 'close', 'print',
  'caches', 'indexedDB', 'IDBKeyRange', 'MediaSource', 'WebSocket', 'EventSource',
  'XMLHttpRequest', 'Notification', 'Permissions', 'ClipboardItem', 'FileList', 'DataTransfer',
  'DragEvent', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'TouchEvent', 'FocusEvent',
  'InputEvent', 'WheelEvent', 'Animation', 'KeyframeEffect', 'SVGElement',
  'CanvasRenderingContext2D', 'OffscreenCanvas', 'Path2D', 'DOMRect', 'DOMMatrix',
  'getSelection', 'NodeFilter', 'TreeWalker', 'Range', 'HTMLImageElement', 'HTMLAudioElement',
  'HTMLVideoElement', 'HTMLMediaElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'HTMLButtonElement', 'HTMLCanvasElement', 'HTMLAnchorElement', 'HTMLDivElement',
  'ShadowRoot', 'FontFace', 'WakeLock', 'MediaSession', 'reportError', 'CSSStyleSheet',
  'CryptoKey', 'SubtleCrypto', 'showOpenFilePicker', 'createImageBitmap', 'ImageBitmap',
  'AudioBuffer', 'GainNode', 'BiquadFilterNode', 'AnalyserNode', 'MediaElementAudioSourceNode',
  'DynamicsCompressorNode', 'EventListener', 'DOMParser', 'XMLSerializer', 'AggregateError',
  '__APP_VERSION__',
]);

function walkSourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'vendor') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full === path.join(srcRoot, 'test')) continue;
      out.push(...walkSourceFiles(full));
    } else if (/\.(jsx?|mjs)$/u.test(entry.name) && !/\.test\./u.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function resolveLocalModule(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [
    base,
    `${base}.js`,
    `${base}.jsx`,
    `${base}.mjs`,
    path.join(base, 'index.js'),
    path.join(base, 'index.jsx'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) || null;
}

function collectModuleExports(absPath, cache) {
  if (cache.has(absPath)) return cache.get(absPath);
  const code = fs.readFileSync(absPath, 'utf8');
  const ast = parse(code, { sourceType: 'module', plugins: ['jsx'] });
  const info = { names: new Set(), hasDefault: false, exportAll: [] };
  cache.set(absPath, info);
  for (const node of ast.program.body) {
    if (node.type === 'ExportDefaultDeclaration') {
      info.hasDefault = true;
    } else if (node.type === 'ExportAllDeclaration') {
      const target = resolveLocalModule(absPath, node.source.value);
      if (target) info.exportAll.push(target);
    } else if (node.type === 'ExportNamedDeclaration') {
      if (node.declaration) {
        if (node.declaration.id?.name) info.names.add(node.declaration.id.name);
        if (node.declaration.declarations) {
          for (const decl of node.declaration.declarations) {
            if (decl.id?.name) info.names.add(decl.id.name);
            else if (decl.id?.properties) {
              for (const prop of decl.id.properties) {
                const name = prop.value?.name || prop.key?.name;
                if (name) info.names.add(name);
              }
            }
          }
        }
      }
      for (const spec of node.specifiers || []) {
        const exported = spec.exported?.name || spec.exported?.value;
        if (exported === 'default') info.hasDefault = true;
        else if (exported) info.names.add(exported);
      }
    }
  }
  return info;
}

function hasExport(absPath, name, cache, seen = new Set()) {
  if (seen.has(absPath)) return false;
  seen.add(absPath);
  const info = collectModuleExports(absPath, cache);
  if (name === 'default') return info.hasDefault;
  if (info.names.has(name)) return true;
  return info.exportAll.some((target) => hasExport(target, name, cache, seen));
}

test('client/src has zero unbound referenced identifiers and zero broken local imports', () => {
  const files = walkSourceFiles(srcRoot);
  const exportCache = new Map();
  const problems = [];

  for (const abs of files) {
    const rel = path.relative(repoRoot, abs).replaceAll('\\', '/');
    const ast = parse(fs.readFileSync(abs, 'utf8'), { sourceType: 'module', plugins: ['jsx'] });

    const seen = new Set();
    traverse(ast, {
      ReferencedIdentifier(p) {
        const name = p.node.name;
        if (ALLOWED_GLOBALS.has(name)) return;
        if ((p.parentPath.isJSXOpeningElement() || p.parentPath.isJSXClosingElement()) && /^[a-z]/u.test(name)) return;
        if (p.scope.hasBinding(name)) return;
        const loc = `${rel}:${p.node.loc?.start?.line ?? 0}`;
        const key = `${loc}:${name}`;
        if (seen.has(key)) return;
        seen.add(key);
        problems.push(`UNBOUND ${loc} -> ${name}`);
      },
    });

    for (const node of ast.program.body) {
      if (node.type !== 'ImportDeclaration') continue;
      const spec = node.source.value;
      if (!spec.startsWith('.') || /\.(css|svg|png|jpg|jpeg|webp|wasm|json)$/u.test(spec)) continue;
      const target = resolveLocalModule(abs, spec);
      if (!target) {
        problems.push(`MISSING_FILE ${rel} -> ${spec}`);
        continue;
      }
      for (const s of node.specifiers) {
        if (s.type === 'ImportDefaultSpecifier' && !hasExport(target, 'default', exportCache)) {
          problems.push(`MISSING_DEFAULT ${rel} from ${spec}`);
        } else if (s.type === 'ImportSpecifier') {
          const imported = s.imported?.name || s.imported?.value;
          if (imported && !hasExport(target, imported, exportCache)) {
            problems.push(`MISSING_EXPORT ${rel} -> ${imported} from ${spec}`);
          }
        }
      }
    }
  }

  assert.deepEqual(problems, []);
});
