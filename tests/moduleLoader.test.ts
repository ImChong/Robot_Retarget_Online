import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  appendRetryParam,
  checkDeploymentStale,
  extractEntryModuleSrc,
  importModuleWithRetry,
  isModuleLoadError,
  ModuleFetchError,
  reloadOnceForStaleDeploy,
  warmAssetInCache,
} from '../src/lib/moduleLoader';
import {
  loadMujocoFactory,
  resetMujocoFactoryForTests,
} from '../src/lib/mujoco/loadMujoco';

function makeMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetMujocoFactoryForTests();
});

describe('isModuleLoadError', () => {
  it('recognises Safari, Chrome, Firefox, and Vite preload module errors', () => {
    expect(isModuleLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(
      isModuleLoadError(
        new TypeError('Failed to fetch dynamically imported module: https://example.com/a.js'),
      ),
    ).toBe(true);
    expect(
      isModuleLoadError(new TypeError('error loading dynamically imported module: https://example.com/a.js')),
    ).toBe(true);
    expect(isModuleLoadError(new Error('Unable to preload CSS for /assets/foo.css'))).toBe(true);
    expect(isModuleLoadError(new Error('Loading chunk 42 failed.'))).toBe(true);
    expect(isModuleLoadError(new ModuleFetchError('HTTP 404', { status: 404, staleAsset: true }))).toBe(
      true,
    );
  });

  it('ignores unrelated runtime or MuJoCo errors', () => {
    expect(isModuleLoadError(new Error('Unknown robot: foo'))).toBe(false);
    expect(isModuleLoadError(new Error('Failed to fetch robot manifest: 500'))).toBe(false);
    expect(isModuleLoadError('Importing a module script failed.')).toBe(false);
    expect(isModuleLoadError(null)).toBe(false);
  });
});

describe('appendRetryParam', () => {
  it('adds retry and nonce params to relative, root-relative, and full URLs', () => {
    expect(appendRetryParam('/assets/mujoco_wasm-abc.js', 1, 1000)).toBe(
      '/assets/mujoco_wasm-abc.js?retry=1&t=1000',
    );
    expect(appendRetryParam('assets/mujoco_wasm.js?v=2#frag', 2, 2000)).toBe(
      'assets/mujoco_wasm.js?v=2&retry=2&t=2000#frag',
    );
    expect(appendRetryParam('https://imchong.github.io/Robot_Retarget_Online/assets/mj.js?x=1', 1, 3000)).toBe(
      'https://imchong.github.io/Robot_Retarget_Online/assets/mj.js?x=1&retry=1&t=3000',
    );
  });
});

describe('importModuleWithRetry', () => {
  const isFactoryMod = (m: unknown): m is { default: () => string } =>
    typeof m === 'object' && m !== null && typeof (m as { default?: unknown }).default === 'function';

  it('succeeds on tier 1 without extra fetches or sleeps', async () => {
    const mod = { default: () => 'ok' };
    const importModule = vi.fn(async () => mod);
    const fetchFn = vi.fn();
    const sleep = vi.fn(async () => undefined);

    const out = await importModuleWithRetry('/assets/mujoco.js', isFactoryMod, {
      importModule,
      fetchFn: fetchFn as unknown as typeof fetch,
      sleep,
    });

    expect(out).toBe(mod);
    expect(importModule).toHaveBeenCalledTimes(1);
    expect(importModule).toHaveBeenCalledWith('/assets/mujoco.js');
    expect(fetchFn).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries on tier 2 with a cache-busting query param after Safari module import failure', async () => {
    const mod = { default: () => 'ok' };
    const importModule = vi
      .fn<(s: string) => Promise<unknown>>()
      .mockRejectedValueOnce(new TypeError('Importing a module script failed.'))
      .mockResolvedValueOnce(mod);
    const fetchFn = vi.fn();
    const sleep = vi.fn(async () => undefined);

    const out = await importModuleWithRetry('/assets/mujoco.js', isFactoryMod, {
      importModule,
      fetchFn: fetchFn as unknown as typeof fetch,
      sleep,
      now: () => 4242,
      retryDelaysMs: [10, 20],
    });

    expect(out).toBe(mod);
    expect(importModule).toHaveBeenCalledTimes(2);
    expect(importModule).toHaveBeenNthCalledWith(1, '/assets/mujoco.js');
    expect(importModule).toHaveBeenNthCalledWith(2, '/assets/mujoco.js?retry=1&t=4242');
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(10);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('falls back to tier 3 fetch + Blob URL and always revokes the Blob URL', async () => {
    const mod = { default: () => 'ok' };
    const importModule = vi
      .fn<(s: string) => Promise<unknown>>()
      .mockRejectedValueOnce(new TypeError('Importing a module script failed.'))
      .mockRejectedValueOnce(new TypeError('Importing a module script failed.'))
      .mockResolvedValueOnce(mod);
    const fetchFn = vi.fn(
      async () =>
        new Response('export default () => "ok";', {
          status: 200,
          headers: { 'content-type': 'application/javascript; charset=utf-8' },
        }),
    );
    const createObjectURL = vi.fn(() => 'blob:https://imchong.github.io/test-blob');
    const revokeObjectURL = vi.fn();
    const sleep = vi.fn(async () => undefined);

    const out = await importModuleWithRetry('/assets/mujoco.js', isFactoryMod, {
      importModule,
      fetchFn: fetchFn as unknown as typeof fetch,
      createObjectURL,
      revokeObjectURL,
      sleep,
      now: () => 9999,
      retryDelaysMs: [10, 20],
    });

    expect(out).toBe(mod);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith('/assets/mujoco.js?retry=2&t=9999', {
      cache: 'reload',
      credentials: 'same-origin',
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(importModule).toHaveBeenNthCalledWith(3, 'blob:https://imchong.github.io/test-blob');
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:https://imchong.github.io/test-blob');
  });

  it('surfaces HTTP 404 or HTML fallback in tier 3 as stale ModuleFetchError without importing', async () => {
    const importModule = vi.fn(async () => {
      throw new TypeError('Importing a module script failed.');
    });
    const createObjectURL = vi.fn();

    const fetch404 = vi.fn(async () => new Response('Not Found', { status: 404 }));
    await expect(
      importModuleWithRetry('/assets/mujoco.js', isFactoryMod, {
        importModule,
        fetchFn: fetch404 as unknown as typeof fetch,
        createObjectURL,
        sleep: async () => undefined,
        retryDelaysMs: [0, 0],
      }),
    ).rejects.toMatchObject({
      name: 'ModuleFetchError',
      status: 404,
      staleAsset: true,
    });
    expect(createObjectURL).not.toHaveBeenCalled();

    const fetchOffline = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(
      importModuleWithRetry('/assets/mujoco.js', isFactoryMod, {
        importModule,
        fetchFn: fetchOffline as unknown as typeof fetch,
        createObjectURL,
        sleep: async () => undefined,
        retryDelaysMs: [0, 0],
      }),
    ).rejects.toMatchObject({
      name: 'ModuleFetchError',
      staleAsset: false,
    });
    expect(createObjectURL).not.toHaveBeenCalled();

    const fetchHtml = vi.fn(
      async () =>
        new Response('<!doctype html><html></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
    );
    await expect(
      importModuleWithRetry('/assets/mujoco.js', isFactoryMod, {
        importModule,
        fetchFn: fetchHtml as unknown as typeof fetch,
        createObjectURL,
        sleep: async () => undefined,
        retryDelaysMs: [0, 0],
      }),
    ).rejects.toMatchObject({
      name: 'ModuleFetchError',
      staleAsset: true,
    });
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('rejects and revokes Blob URL when the loaded module fails validation', async () => {
    const invalidMod = { notDefault: true };
    const importModule = vi.fn(async () => invalidMod);
    const fetchFn = vi.fn(
      async () =>
        new Response('export const notDefault = true;', {
          status: 200,
          headers: { 'content-type': 'application/javascript' },
        }),
    );
    const createObjectURL = vi.fn(() => 'blob:bad');
    const revokeObjectURL = vi.fn();

    await expect(
      importModuleWithRetry('/assets/mujoco.js', isFactoryMod, {
        importModule,
        fetchFn: fetchFn as unknown as typeof fetch,
        createObjectURL,
        revokeObjectURL,
        sleep: async () => undefined,
        retryDelaysMs: [0, 0],
      }),
    ).rejects.toThrow('expected export');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:bad');
  });
});

describe('warmAssetInCache', () => {
  it('drains the response stream cleanly without retaining body', async () => {
    let chunksLeft = 2;
    let released = false;
    const fakeResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/javascript' }),
      body: {
        getReader: () => ({
          read: async () =>
            chunksLeft-- > 0
              ? { done: false, value: new Uint8Array([1, 2, 3]) }
              : { done: true, value: undefined },
          releaseLock: () => {
            released = true;
          },
        }),
      },
    } as unknown as Response;
    const fetchFn = vi.fn(async () => fakeResponse);

    await warmAssetInCache('/assets/mujoco.js', fetchFn as unknown as typeof fetch);
    expect(fetchFn).toHaveBeenCalledWith('/assets/mujoco.js', { credentials: 'same-origin' });
    expect(released).toBe(true);
  });

  it('throws ModuleFetchError on HTTP error status', async () => {
    const fetchFn = vi.fn(async () => new Response('Missing', { status: 404 }));
    await expect(
      warmAssetInCache('/assets/mujoco.js', fetchFn as unknown as typeof fetch),
    ).rejects.toMatchObject({
      name: 'ModuleFetchError',
      status: 404,
      staleAsset: true,
    });
  });
});

describe('stale deployment detection and guarded reload', () => {
  it('extracts module script src regardless of attribute order', () => {
    expect(
      extractEntryModuleSrc(
        '<html><body><script type="module" crossorigin src="/Robot_Retarget_Online/assets/index-AAA.js"></script></body></html>',
      ),
    ).toBe('/Robot_Retarget_Online/assets/index-AAA.js');
    expect(
      extractEntryModuleSrc('<script crossorigin src="/assets/index-BBB.js" type="module"></script>'),
    ).toBe('/assets/index-BBB.js');
    expect(extractEntryModuleSrc('<html><body><script src="/legacy.js"></script></body></html>')).toBeNull();
  });

  it('detects stale entry hashes while returning false when unchanged or offline', async () => {
    const sameHtml = '<script type="module" crossorigin src="/Robot_Retarget_Online/assets/index-AAA.js"></script>';
    const newerHtml = '<script type="module" crossorigin src="/Robot_Retarget_Online/assets/index-BBB.js"></script>';

    expect(
      await checkDeploymentStale({
        baseUrl: '/Robot_Retarget_Online/',
        currentEntrySrc: '/Robot_Retarget_Online/assets/index-AAA.js',
        fetchFn: (async () => new Response(newerHtml, { status: 200 })) as unknown as typeof fetch,
      }),
    ).toBe(true);

    expect(
      await checkDeploymentStale({
        baseUrl: '/Robot_Retarget_Online/',
        currentEntrySrc: '/Robot_Retarget_Online/assets/index-AAA.js',
        fetchFn: (async () => new Response(sameHtml, { status: 200 })) as unknown as typeof fetch,
      }),
    ).toBe(false);

    expect(
      await checkDeploymentStale({
        baseUrl: '/Robot_Retarget_Online/',
        currentEntrySrc: '/Robot_Retarget_Online/assets/index-AAA.js',
        fetchFn: (async () => {
          throw new TypeError('Load failed');
        }) as unknown as typeof fetch,
      }),
    ).toBe(false);
  });

  it('reloads once and enforces cooldown before allowing another reload', () => {
    const storage = makeMemoryStorage();
    const reload = vi.fn();
    let clock = 100_000;

    expect(
      reloadOnceForStaleDeploy({ storage, reload, now: () => clock, cooldownMs: 15_000 }),
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    clock += 5_000;
    expect(
      reloadOnceForStaleDeploy({ storage, reload, now: () => clock, cooldownMs: 15_000 }),
    ).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    clock += 15_000;
    expect(
      reloadOnceForStaleDeploy({ storage, reload, now: () => clock, cooldownMs: 15_000 }),
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});

describe('loadMujocoFactory recovery', () => {
  it('clears the rejected promise cache so a retry succeeds and then caches the factory', async () => {
    vi.stubGlobal('window', {});
    resetMujocoFactoryForTests();

    const failImport = vi.fn(async () => {
      throw new TypeError('Importing a module script failed.');
    });
    const failFetch = vi.fn(async () => {
      throw new TypeError('Load failed');
    });

    await expect(
      loadMujocoFactory({
        importModule: failImport,
        fetchFn: failFetch as unknown as typeof fetch,
        sleep: async () => undefined,
        retryDelaysMs: [0, 0],
      }),
    ).rejects.toThrow('Load failed');

    const fakeFactory = vi.fn(async () => ({ FS: {} }));
    const okImport = vi.fn(async () => ({ default: fakeFactory }));

    const first = await loadMujocoFactory({
      importModule: okImport,
      sleep: async () => undefined,
      retryDelaysMs: [0, 0],
    });
    const second = await loadMujocoFactory({
      importModule: failImport,
      sleep: async () => undefined,
      retryDelaysMs: [0, 0],
    });

    expect(first).toBe(fakeFactory);
    expect(second).toBe(fakeFactory);
    expect(okImport).toHaveBeenCalledTimes(1);
  });

  it('loads the real mujoco-js factory in Node when no window global exists', async () => {
    resetMujocoFactoryForTests();
    const factory = await loadMujocoFactory();
    expect(typeof factory).toBe('function');
  });
});
