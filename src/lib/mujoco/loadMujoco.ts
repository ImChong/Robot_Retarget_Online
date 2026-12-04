import mujocoModuleUrl from 'mujoco-js/dist/mujoco_wasm.js?url';
import {
  importModuleWithRetry,
  warmAssetInCache,
  type ModuleLoadDeps,
} from '@/lib/moduleLoader';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MujocoFactory = () => Promise<any>;

interface MujocoModuleExports {
  default: MujocoFactory;
}

let cachedFactory: MujocoFactory | null = null;
let factoryPromise: Promise<MujocoFactory> | null = null;

function isMujocoModule(mod: unknown): mod is MujocoModuleExports {
  return (
    typeof mod === 'object' &&
    mod !== null &&
    typeof (mod as { default?: unknown }).default === 'function'
  );
}

/**
 * Load and cache the `mujoco-js` factory function without coupling it into
 * Rollup's chunk graph or Vite's `__vitePreload` helper.
 *
 * Caching the factory separately from the instantiated WASM heap lets
 * `resetMujocoModule()` spin up a fresh heap on robot switch without
 * re-downloading or re-parsing the 11 MB JS bundle, while clearing rejected
 * promises on error so transient failures can recover on retry.
 */
export function loadMujocoFactory(deps?: ModuleLoadDeps): Promise<MujocoFactory> {
  if (cachedFactory) return Promise.resolve(cachedFactory);
  if (!factoryPromise) {
    factoryPromise = (async () => {
      let mod: MujocoModuleExports;
      if (typeof window === 'undefined') {
        // Keep the specifier indirect so Rollup does not emit a second 11 MB
        // chunk alongside the standalone `?url` asset in browser builds.
        const pkg = 'mujoco-js';
        const imported = await import(/* @vite-ignore */ pkg);
        if (!isMujocoModule(imported)) {
          throw new Error('mujoco-js did not export a default factory.');
        }
        mod = imported;
      } else {
        mod = await importModuleWithRetry(mujocoModuleUrl, isMujocoModule, deps);
      }
      cachedFactory = mod.default;
      return cachedFactory;
    })().catch((err) => {
      factoryPromise = null;
      throw err;
    });
  }
  return factoryPromise;
}

/**
 * Warm the standalone MuJoCo JS asset in the browser HTTP cache without
 * compiling it or touching the ES module map.
 */
export async function prefetchMujocoModule(): Promise<void> {
  if (typeof window === 'undefined' || cachedFactory) return;
  await warmAssetInCache(mujocoModuleUrl);
}

export function resetMujocoFactoryForTests(): void {
  cachedFactory = null;
  factoryPromise = null;
}
