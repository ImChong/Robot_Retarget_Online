/**
 * MuJoCo WASM runtime: module bootstrap, robot asset mounting, model loading.
 *
 * Uses the official `mujoco-js` bindings (google-deepmind/mujoco wasm build).
 */

import { loadMujocoFactory } from './loadMujoco';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MujocoModule = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MjModel = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MjData = any;

let mujocoPromise: Promise<MujocoModule> | null = null;
let mujocoInstance: MujocoModule | null = null;
let activeRobotKey: string | null = null;

export function getMujoco(): Promise<MujocoModule> {
  if (!mujocoPromise) {
    mujocoPromise = (async () => {
      const loadMujoco = await loadMujocoFactory();
      const mujoco = await loadMujoco();
      mujocoInstance = mujoco;
      mujoco.FS.mkdir('/working');
      mujoco.FS.mount(mujoco.MEMFS, { root: '.' }, '/working');
      return mujoco;
    })().catch((err) => {
      mujocoPromise = null;
      mujocoInstance = null;
      throw err;
    });
  }
  return mujocoPromise;
}

/**
 * Tear down the singleton MuJoCo WASM module so the next load gets a fresh heap.
 * MuJoCo mesh compilation can temporarily need multiple GB; `model.delete()` alone
 * does not shrink the Emscripten heap enough to load another full humanoid.
 */
export async function resetMujocoModule() {
  for (const [id, robot] of [...loadedRobots.entries()]) {
    disposeRobotModel(robot);
    loadedRobots.delete(id);
    if (mujocoInstance) removeVfsTree(mujocoInstance, robotVfsDir(id));
  }

  const { clearCustomRobotCache } = await import('./customRobot');
  clearCustomRobotCache();

  if (mujocoInstance) {
    try {
      mujocoInstance.FS.unmount('/working');
    } catch {
      // ignore
    }
  }

  mujocoInstance = null;
  mujocoPromise = null;
  activeRobotKey = null;
}

export interface RobotManifestEntry {
  id: string;
  label: string;
  xml: string;
  /** files relative to robots/<id>/ */
  files: string[];
  /**
   * Production builds only: the subset of `files` shipped as `<file>.gz`
   * (see scripts/compressRobotMeshes.ts). Absent in dev, where files are raw.
   */
  gzFiles?: string[];
  baseBody: string;
  /** Body whose local +X defines viewport facing; defaults to baseBody when omitted. */
  alignBody?: string;
  camDistance: number;
  configKey: string;
}

export interface RobotModel {
  id: string;
  mujoco: MujocoModule;
  model: MjModel;
  data: MjData;
  bodyNames: string[]; // index = body id
  bodyIds: Map<string, number>;
  jointNames: string[]; // index = joint id
  /** names of non-free joints in qpos order (for dof_pos export) */
  dofJointNames: string[];
  nq: number;
  nv: number;
}

const loadedRobots = new Map<string, RobotModel>();
let manifestCache: RobotManifestEntry[] | null = null;

/** Release MuJoCo WASM allocations held by a loaded robot. */
export function disposeRobotModel(robot: RobotModel) {
  robot.data?.delete?.();
  robot.model?.delete?.();
}

function robotVfsDir(robotId: string): string {
  return `/working/robots/${robotId}`;
}

/** Remove a path from the MuJoCo MEMFS tree (files or directories). */
export function removeVfsTree(mujoco: MujocoModule, path: string) {
  try {
    if (!mujoco.FS.analyzePath(path).exists) return;
    const stat = mujoco.FS.stat(path);
    if (mujoco.FS.isDir(stat.mode)) {
      for (const entry of mujoco.FS.readdir(path) as string[]) {
        if (entry === '.' || entry === '..') continue;
        removeVfsTree(mujoco, `${path}/${entry}`);
      }
      mujoco.FS.rmdir(path);
    } else {
      mujoco.FS.unlink(path);
    }
  } catch {
    // Best-effort cleanup; missing paths are fine.
  }
}

/**
 * True once a robot's WASM objects were freed (`disposeRobotModel`, e.g. via
 * `resetMujocoModule()` when another robot was loaded — only one robot is kept
 * alive). Views that cached the `RobotModel` must stop touching it: any
 * `data`/`model` access on a deleted embind object throws a BindingError.
 */
export function isRobotModelDisposed(robot: RobotModel): boolean {
  const d = robot.data as unknown as { isDeleted?: () => boolean };
  return typeof d.isDeleted === 'function' ? d.isDeleted() : false;
}

/** Drop a built-in robot from the in-memory cache and free its WASM assets. */
export function unloadRobot(robotId: string) {
  const cached = loadedRobots.get(robotId);
  if (!cached) return;
  disposeRobotModel(cached);
  loadedRobots.delete(robotId);
  removeVfsTree(cached.mujoco, robotVfsDir(robotId));
}

/** Keep only `keepId` in the built-in robot cache (frees all others). */
export function unloadOtherRobots(keepId?: string) {
  for (const id of [...loadedRobots.keys()]) {
    if (id !== keepId) unloadRobot(id);
  }
}

let robotLoadChain: Promise<unknown> = Promise.resolve();

function serializeRobotLoad<T>(fn: () => Promise<T>): Promise<T> {
  const run = robotLoadChain.then(fn, fn);
  robotLoadChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function getRobotManifest(): Promise<RobotManifestEntry[]> {
  if (manifestCache) return manifestCache;
  const url = `${import.meta.env.BASE_URL}robots/manifest.json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch robot manifest: ${res.status}`);
  manifestCache = (await res.json()) as RobotManifestEntry[];
  return manifestCache;
}

export async function prepareRobotSlot(
  robotKey: string,
  cached: RobotModel | null = null,
): Promise<RobotModel | null> {
  if (activeRobotKey === robotKey) {
    if (cached) return cached;
    const builtIn = loadedRobots.get(robotKey);
    if (builtIn) return builtIn;
  }
  await resetMujocoModule();
  activeRobotKey = robotKey;
  return null;
}

const FETCH_CONCURRENCY = 8;

async function runPool<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(workers);
}

/**
 * Fetch one robot asset; `gz` files are fetched as `<url>.gz` and inflated here.
 * A 404 retries the other form, so a manifest cached from before/after a
 * deploy (Pages caches it for 10 minutes) still finds the meshes.
 */
async function fetchRobotFile(url: string, gz: boolean): Promise<Uint8Array> {
  let target = gz ? `${url}.gz` : url;
  let res = await fetch(target);
  if (res.status === 404 && /\.(stl|obj)$/i.test(url)) {
    gz = !gz;
    target = gz ? `${url}.gz` : url;
    res = await fetch(target);
  }
  if (!res.ok) throw new Error(`Failed to fetch ${target}: ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  // A host that labels .gz with Content-Encoding has already inflated it.
  if (!gz || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  return gunzip(bytes);
}

async function gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'function') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const { gunzipSync } = await import('fflate');
  return gunzipSync(bytes);
}

export async function loadRobot(
  robotId: string,
  onProgress?: (loaded: number, total: number, file: string) => void,
): Promise<RobotModel> {
  return serializeRobotLoad(() => loadRobotImpl(robotId, onProgress));
}

async function loadRobotImpl(
  robotId: string,
  onProgress?: (loaded: number, total: number, file: string) => void,
): Promise<RobotModel> {
  const cached = await prepareRobotSlot(robotId, loadedRobots.get(robotId) ?? null);
  if (cached) return cached;

  const [mujoco, manifest] = await Promise.all([getMujoco(), getRobotManifest()]);
  const entry = manifest.find((e) => e.id === robotId);
  if (!entry) throw new Error(`Unknown robot: ${robotId}`);

  const dir = `/working/robots/${robotId}`;
  ensureDir(mujoco, dir);

  let done = 0;
  const total = entry.files.length;
  const gzFiles = new Set(entry.gzFiles ?? []);
  // A fixed number of requests in flight: a new one starts as soon as any
  // finishes, rather than each batch waiting on its slowest file.
  await runPool(entry.files, FETCH_CONCURRENCY, async (rel) => {
    const url = `${import.meta.env.BASE_URL}robots/${robotId}/${rel}`;
    const buf = await fetchRobotFile(url, gzFiles.has(rel));
    const path = `${dir}/${rel}`;
    ensureDir(mujoco, path.substring(0, path.lastIndexOf('/')));
    mujoco.FS.writeFile(path, buf);
    done++;
    onProgress?.(done, total, rel);
  });

  const model = mujoco.MjModel.loadFromXML(`${dir}/${entry.xml}`);
  const data = new mujoco.MjData(model);
  const robot = buildRobotModel(mujoco, robotId, model, data);
  loadedRobots.set(robotId, robot);
  return robot;
}

/** Build a RobotModel directly from an MJCF string (tests / ad-hoc models). */
export async function loadRobotFromXmlString(id: string, xml: string): Promise<RobotModel> {
  const mujoco = await getMujoco();
  const path = `/working/${id}.xml`;
  mujoco.FS.writeFile(path, xml);
  const model = mujoco.MjModel.loadFromXML(path);
  const data = new mujoco.MjData(model);
  return buildRobotModel(mujoco, id, model, data);
}

export function buildRobotModel(
  mujoco: MujocoModule,
  id: string,
  model: MjModel,
  data: MjData,
): RobotModel {
  const bodyNames: string[] = [];
  const bodyIds = new Map<string, number>();
  for (let b = 0; b < model.nbody; b++) {
    const name = mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_BODY.value, b) ?? `body_${b}`;
    bodyNames.push(name);
    bodyIds.set(name, b);
  }
  const jointNames: string[] = [];
  for (let j = 0; j < model.njnt; j++) {
    jointNames.push(
      mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_JOINT.value, j) ?? `joint_${j}`,
    );
  }
  const FREE = 0; // mjJNT_FREE
  const jntType = model.jnt_type as Int32Array;
  const dofJointNames: string[] = [];
  for (let j = 0; j < model.njnt; j++) {
    if (jntType[j] !== FREE) dofJointNames.push(jointNames[j]);
  }
  return {
    id,
    mujoco,
    model,
    data,
    bodyNames,
    bodyIds,
    jointNames,
    dofJointNames,
    nq: model.nq,
    nv: model.nv,
  };
}

export function ensureDir(mujoco: MujocoModule, path: string) {
  const parts = path.split('/').filter(Boolean);
  let cur = '';
  for (const p of parts) {
    cur += '/' + p;
    if (!mujoco.FS.analyzePath(cur).exists) mujoco.FS.mkdir(cur);
  }
}
