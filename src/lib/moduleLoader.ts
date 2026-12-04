/**
 * Resilient dynamic ES-module loading and stale-deployment recovery.
 *
 * Safari / WebKit caches failed `import()` specifiers in the HTML module map
 * and can fail on large or `<link rel="modulepreload">` chunks (`Importing a
 * module script failed.`). Retrying with a fresh query string bypasses the
 * poisoned module-map entry, and falling back to `fetch(..., { cache: 'reload' })`
 * + a temporary Blob URL recovers from broken preload/network caches while
 * exposing HTTP status / HTML-fallback responses that `import()` hides.
 */

const STALE_RELOAD_KEY = 'rro-stale-chunk-reload-at';
const DEFAULT_RELOAD_COOLDOWN_MS = 15_000;
const DEFAULT_RETRY_DELAYS_MS: readonly [number, number] = [400, 1200];

const MODULE_LOAD_ERROR_PATTERNS = [
  'importing a module script failed',
  'failed to fetch dynamically imported module',
  'error loading dynamically imported module',
  'unable to preload css',
  'loading chunk',
];

export interface ModuleFetchErrorOptions {
  status?: number;
  staleAsset?: boolean;
  cause?: unknown;
}

export class ModuleFetchError extends Error {
  readonly status?: number;
  readonly staleAsset: boolean;

  constructor(message: string, options: ModuleFetchErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ModuleFetchError';
    this.status = options.status;
    this.staleAsset = options.staleAsset ?? false;
  }
}

export interface ModuleLoadDeps {
  importModule?: (specifier: string) => Promise<unknown>;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  retryDelaysMs?: readonly [number, number];
}

export interface StaleCheckOptions {
  baseUrl?: string;
  currentEntrySrc?: string | null;
  fetchFn?: typeof fetch;
}

export interface StaleReloadOptions {
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  reload?: () => void;
  now?: () => number;
  cooldownMs?: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function defaultImportModule(specifier: string): Promise<unknown> {
  return import(/* @vite-ignore */ specifier);
}

/** True when `err` looks like a failed dynamic ES-module or Vite chunk fetch. */
export function isModuleLoadError(err: unknown): boolean {
  if (err instanceof ModuleFetchError) return true;
  if (!err || typeof err !== 'object') return false;
  const msg = (err as { message?: unknown }).message;
  if (typeof msg !== 'string') return false;
  const lower = msg.toLowerCase();
  if (lower.includes('loading chunk') && lower.includes('failed')) return true;
  return MODULE_LOAD_ERROR_PATTERNS.some((p) => p !== 'loading chunk' && lower.includes(p));
}

/**
 * Append `retry` and `t` query params to `url`, preserving any existing query
 * string / hash and keeping relative URLs relative.
 */
export function appendRetryParam(url: string, attempt: number, nonce = Date.now()): string {
  const hasScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(url);
  if (hasScheme) {
    const parsed = new URL(url);
    parsed.searchParams.set('retry', String(attempt));
    parsed.searchParams.set('t', String(nonce));
    return parsed.toString();
  }
  if (url.startsWith('//')) {
    const parsed = new URL(`https:${url}`);
    parsed.searchParams.set('retry', String(attempt));
    parsed.searchParams.set('t', String(nonce));
    return `//${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`;
  }
  if (url.startsWith('/')) {
    const parsed = new URL(url, 'https://rro.invalid');
    parsed.searchParams.set('retry', String(attempt));
    parsed.searchParams.set('t', String(nonce));
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  }

  const hashIdx = url.indexOf('#');
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
  const withoutHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const queryIdx = withoutHash.indexOf('?');
  const path = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
  const params = new URLSearchParams(queryIdx >= 0 ? withoutHash.slice(queryIdx + 1) : '');
  params.set('retry', String(attempt));
  params.set('t', String(nonce));
  return `${path}?${params.toString()}${hash}`;
}

function assertValidModule<T>(mod: unknown, validate?: (m: unknown) => m is T): T {
  if (validate && !validate(mod)) {
    throw new Error('Loaded module did not expose the expected export.');
  }
  return mod as T;
}

/**
 * Load an ES module with three escalating tiers:
 * 1. Native `import(url)` (uses normal browser HTTP cache).
 * 2. Delayed `import(url?retry=1&t=...)` (bypasses poisoned module-map entry).
 * 3. `fetch(url?retry=2&t=..., { cache: 'reload' })` -> Blob URL `import()`,
 *    surfacing HTTP 404 or HTML fallback errors as `ModuleFetchError`.
 */
export async function importModuleWithRetry<T = unknown>(
  url: string,
  validate?: (mod: unknown) => mod is T,
  deps: ModuleLoadDeps = {},
): Promise<T> {
  const importModule = deps.importModule ?? defaultImportModule;
  const fetchFn = deps.fetchFn ?? globalThis.fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const createObjectURL = deps.createObjectURL ?? URL.createObjectURL;
  const revokeObjectURL = deps.revokeObjectURL ?? URL.revokeObjectURL;
  const [delay1, delay2] = deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;

  try {
    return assertValidModule(await importModule(url), validate);
  } catch {
    // Retry with cache-busting query param below.
  }

  if (delay1 > 0) await sleep(delay1);
  try {
    return assertValidModule(await importModule(appendRetryParam(url, 1, now())), validate);
  } catch {
    // Fall back to explicit fetch + Blob import below.
  }

  if (delay2 > 0) await sleep(delay2);
  const fetchUrl = appendRetryParam(url, 2, now());
  let bytes: ArrayBuffer;
  try {
    const res = await fetchFn(fetchUrl, { cache: 'reload', credentials: 'same-origin' });
    if (!res.ok) {
      throw new ModuleFetchError(`HTTP ${res.status} fetching ${url}`, {
        status: res.status,
        staleAsset: res.status === 404,
      });
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (/text\/html/i.test(contentType)) {
      throw new ModuleFetchError(`Unexpected HTML response (${contentType}) for ${url}`, {
        status: res.status,
        staleAsset: true,
      });
    }
    bytes = await res.arrayBuffer();
  } catch (err) {
    if (err instanceof ModuleFetchError) throw err;
    const detail = err instanceof Error ? err.message : String(err);
    throw new ModuleFetchError(`Failed to fetch ${url}: ${detail}`, {
      staleAsset: false,
      cause: err,
    });
  }

  const blobUrl = createObjectURL(new Blob([bytes], { type: 'application/javascript' }));
  try {
    return assertValidModule(await importModule(blobUrl), validate);
  } finally {
    revokeObjectURL(blobUrl);
  }
}

/**
 * Warm a static asset into the browser HTTP cache without keeping its body in
 * JS heap and without entering the ES module map.
 */
export async function warmAssetInCache(url: string, fetchFn: typeof fetch = globalThis.fetch): Promise<void> {
  const res = await fetchFn(url, { credentials: 'same-origin' });
  if (!res.ok) {
    throw new ModuleFetchError(`Failed to prefetch ${url}: HTTP ${res.status}`, {
      status: res.status,
      staleAsset: res.status === 404,
    });
  }
  const contentType = res.headers.get('content-type') ?? '';
  if (/text\/html/i.test(contentType)) {
    throw new ModuleFetchError(`Unexpected HTML prefetch response for ${url}`, {
      status: res.status,
      staleAsset: true,
    });
  }
  if (res.body) {
    const reader = res.body.getReader();
    try {
      while (true) {
        const { done } = await reader.read();
        if (done) break;
      }
    } finally {
      reader.releaseLock();
    }
    return;
  }
  await res.arrayBuffer();
}

/** Extract the entry `<script type="module" src="...">` attribute from HTML. */
export function extractEntryModuleSrc(html: string): string | null {
  for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    const attrs = match[1];
    if (!/\btype\s*=\s*(?:"module"|'module'|module\b)/i.test(attrs)) continue;
    const srcMatch = attrs.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    const src = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3];
    if (src) return src;
  }
  return null;
}

function normalizeScriptPath(src: string): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://rro.invalid';
  try {
    return new URL(src, origin).pathname;
  } catch {
    return src;
  }
}

function readCurrentEntrySrc(): string | null {
  if (typeof document === 'undefined') return null;
  return document.querySelector('script[type="module"][src]')?.getAttribute('src') ?? null;
}

/**
 * Fetch the app's `index.html` fresh and check whether a newer deployment has
 * changed the entry module hash. Returns `false` when offline or unreachable.
 */
export async function checkDeploymentStale(options: StaleCheckOptions = {}): Promise<boolean> {
  const currentEntrySrc =
    options.currentEntrySrc !== undefined ? options.currentEntrySrc : readCurrentEntrySrc();
  if (!currentEntrySrc) return false;

  const baseUrl =
    options.baseUrl ??
    (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL ? import.meta.env.BASE_URL : '/');
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  try {
    const res = await fetchFn(baseUrl, { cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) return false;
    const html = await res.text();
    const latestEntrySrc = extractEntryModuleSrc(html);
    if (!latestEntrySrc) return false;
    return normalizeScriptPath(latestEntrySrc) !== normalizeScriptPath(currentEntrySrc);
  } catch {
    return false;
  }
}

/**
 * Reload the page at most once within `cooldownMs` when a stale deployment is
 * detected, preventing reload loops if assets continue to fail.
 */
export function reloadOnceForStaleDeploy(options: StaleReloadOptions = {}): boolean {
  let storage: Pick<Storage, 'getItem' | 'setItem'> | null = null;
  if (options.storage !== undefined) {
    storage = options.storage;
  } else {
    try {
      storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null;
    } catch {
      storage = null;
    }
  }

  const now = options.now ?? Date.now;
  const cooldownMs = options.cooldownMs ?? DEFAULT_RELOAD_COOLDOWN_MS;
  const reload =
    options.reload ?? (typeof window !== 'undefined' ? () => window.location.reload() : undefined);

  if (!storage) return false;

  const ts = now();
  try {
    const prev = Number(storage.getItem(STALE_RELOAD_KEY) ?? '');
    if (Number.isFinite(prev) && prev > 0 && ts - prev < cooldownMs) {
      return false;
    }
    storage.setItem(STALE_RELOAD_KEY, String(ts));
  } catch {
    return false;
  }

  reload?.();
  return true;
}
