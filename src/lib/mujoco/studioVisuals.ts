/**
 * Unified 3D studio visual system (Z-up, Three.js r177), aligned with
 * `ImChong/Robot_Learning_Sim2Sim_Online` (PR #193 & PR #197) and
 * `ImChong/ImChong.github.io` (#140 & #143 Scheme A dot-matrix + 1m grid floor).
 *
 * Provides:
 * - Dark (Proposal B: charcoal dot-matrix) & Light (Proposal D warm paper + B dot-matrix) themes
 * - Seamless `SkyDome` + `FogExp2` horizon matching
 * - Z-up PMREM 4-softbox IBL + 2048px anchor-tracking 3-point studio lighting
 * - Distance-faded planar `Reflector` dot-matrix floor with 2m tile snapping
 * - Universal robot part classification & BVH skeleton PBR specs
 *
 * Kept pure (Three.js + types only, no Vue/DOM runtime required in Node tests).
 */

import * as THREE from 'three';
import type { AppTheme } from '@/composables/useAppTheme';
import type { RobotModel } from './runtime';
import { Reflector } from '../viewport/Reflector';

/** Stage pass: SkyDome, dot-matrix Reflector floor, spotlight, robots, BVH skeleton, shadow casters. */
export const STAGE_LAYER = 0;
/** Overlay pass: unlit/auxiliary helpers composited after Stage pass (`NoToneMapping`). */
export const OVERLAY_LAYER = 2;

/** Three.js r177 physical lights omit r151's legacy `Math.PI` irradiance multiplier. */
export const STUDIO_LEGACY_LIGHT_SCALE = Math.PI;

export type RobotPartRole = 'shell' | 'frame' | 'visor' | 'chromatic' | 'translucent';

export interface RobotMaterialSpec {
  color?: string;
  metalness: number;
  roughness: number;
  envMapIntensity: number;
}

export interface FloorSpotlightSpec {
  color: string;
  opacity: number;
}

export interface StudioFloorSpec {
  style: 'dot-matrix';
  base: string;
  grid: string;
  dotMinor: string;
  dotMajor: string;
  roughness: number;
  metalness: number;
  reflectivity: number;
  envMapIntensity: number;
  fadeNear: number;
  fadeFar: number;
  spotlight: FloorSpotlightSpec | null;
}

export interface SkeletonMaterialSpec {
  color: string;
  emissive?: string;
  metalness: number;
  roughness: number;
  envMapIntensity: number;
  bumpScale?: number;
}

export interface StudioSkeletonSpec {
  bone: SkeletonMaterialSpec;
  joint: SkeletonMaterialSpec;
  selected: SkeletonMaterialSpec;
}

export interface StudioLightSpec {
  color: string;
  intensity: number;
}

export interface StudioHemiSpec {
  sky: string;
  ground: string;
  intensity: number;
}

export interface StudioIblSpec {
  room: string;
  ceiling: string;
  key: string;
  fill: string;
  rim: string;
}

export interface StudioThemeSpec {
  horizon: string;
  fogDensity: number;
  toneMappingExposure: number;
  floor: StudioFloorSpec;
  robot: Record<RobotPartRole, RobotMaterialSpec>;
  skeleton: StudioSkeletonSpec;
  lights: {
    key: StudioLightSpec;
    fill: StudioLightSpec;
    rim: StudioLightSpec;
    hemi: StudioHemiSpec;
  };
  ibl: StudioIblSpec;
}

export interface StudioLightRig {
  hemi: THREE.HemisphereLight;
  key: THREE.DirectionalLight;
  fill: THREE.DirectionalLight;
  rim: THREE.DirectionalLight;
}

export interface ClassifyRobotPartInput {
  origRgba: readonly number[] | Float32Array;
  bodyName?: string;
  meshName?: string;
  isG1?: boolean;
}

export const STUDIO_THEMES: Record<AppTheme, StudioThemeSpec> = {
  light: {
    horizon: '#eceae4',
    fogDensity: 0.044,
    toneMappingExposure: 1.0,
    floor: {
      style: 'dot-matrix',
      base: '#c9c6be',
      grid: '#8c8980',
      dotMinor: '#737068',
      dotMajor: '#47453f',
      roughness: 0.84,
      metalness: 0.0,
      reflectivity: 0.1,
      envMapIntensity: 0.08,
      fadeNear: 1.0,
      fadeFar: 12.0,
      spotlight: null,
    },
    robot: {
      shell: { color: '#c4c9d1', metalness: 0.38, roughness: 0.3, envMapIntensity: 0.92 },
      frame: { color: '#191c22', metalness: 0.22, roughness: 0.46, envMapIntensity: 0.65 },
      visor: { color: '#14171c', metalness: 0.26, roughness: 0.28, envMapIntensity: 0.85 },
      chromatic: { metalness: 0.22, roughness: 0.36, envMapIntensity: 0.85 },
      translucent: { metalness: 0.1, roughness: 0.25, envMapIntensity: 0.6 },
    },
    skeleton: {
      bone: {
        color: '#464d59',
        emissive: '#000000',
        metalness: 0.05,
        roughness: 0.8,
        envMapIntensity: 0.22,
        bumpScale: 0.0024,
      },
      joint: {
        color: '#1e50b5',
        emissive: '#000000',
        metalness: 0.06,
        roughness: 0.74,
        envMapIntensity: 0.24,
        bumpScale: 0.0024,
      },
      selected: {
        color: '#d47400',
        emissive: '#261000',
        metalness: 0.05,
        roughness: 0.7,
        envMapIntensity: 0.25,
        bumpScale: 0.002,
      },
    },
    lights: {
      key: { color: '#fffdf8', intensity: 1.38 },
      fill: { color: '#e4ecf8', intensity: 0.44 },
      rim: { color: '#ffffff', intensity: 0.56 },
      hemi: { sky: '#ffffff', ground: '#c2beb4', intensity: 0.64 },
    },
    ibl: {
      room: '#c9c5bc',
      ceiling: '#ffffff',
      key: '#fffdf8',
      fill: '#e4ecf8',
      rim: '#ffffff',
    },
  },
  dark: {
    horizon: '#1b1b1b',
    fogDensity: 0.05,
    toneMappingExposure: 1.04,
    floor: {
      style: 'dot-matrix',
      base: '#16181c',
      grid: '#272e3b',
      dotMinor: '#3a4559',
      dotMajor: '#536382',
      roughness: 0.78,
      metalness: 0.0,
      reflectivity: 0.13,
      envMapIntensity: 0.08,
      fadeNear: 1.0,
      fadeFar: 12.0,
      spotlight: { color: '#8ab8fa', opacity: 0.026 },
    },
    robot: {
      shell: { color: '#e6e5e0', metalness: 0.24, roughness: 0.34, envMapIntensity: 0.88 },
      frame: { color: '#1f1f1f', metalness: 0.16, roughness: 0.52, envMapIntensity: 0.65 },
      visor: { color: '#181818', metalness: 0.24, roughness: 0.28, envMapIntensity: 0.85 },
      chromatic: { metalness: 0.22, roughness: 0.36, envMapIntensity: 0.85 },
      translucent: { metalness: 0.1, roughness: 0.25, envMapIntensity: 0.6 },
    },
    skeleton: {
      bone: {
        color: '#4e5664',
        emissive: '#000000',
        metalness: 0.06,
        roughness: 0.78,
        envMapIntensity: 0.28,
        bumpScale: 0.0024,
      },
      joint: {
        color: '#2e68c9',
        emissive: '#000000',
        metalness: 0.08,
        roughness: 0.72,
        envMapIntensity: 0.3,
        bumpScale: 0.0024,
      },
      selected: {
        color: '#d9822b',
        emissive: '#2a1200',
        metalness: 0.06,
        roughness: 0.68,
        envMapIntensity: 0.3,
        bumpScale: 0.002,
      },
    },
    lights: {
      key: { color: '#fffcf7', intensity: 1.85 },
      fill: { color: '#dce4ef', intensity: 0.48 },
      rim: { color: '#f4f6fa', intensity: 0.92 },
      hemi: { sky: '#d4d6d8', ground: '#1f1f1f', intensity: 0.38 },
    },
    ibl: {
      room: '#161616',
      ceiling: '#dcddd9',
      key: '#fffbf4',
      fill: '#b8c4d4',
      rim: '#eef2f8',
    },
  },
};

/**
 * Identify Unitree G1 robots (built-in `unitree_g1` / `unitree_g1_with_hands`
 * and Gallery/custom G1 URDFs where fixed `pelvis_contour_link` may be merged
 * into `pelvis` as a mesh geom).
 */
export function isUnitreeG1Model(robot: RobotModel): boolean {
  if (
    robot.id === 'unitree_g1' ||
    robot.id === 'unitree_g1_with_hands' ||
    robot.bodyIds.has('pelvis_contour_link')
  ) {
    return true;
  }

  const { mujoco, model } = robot;
  const meshObjType = mujoco?.mjtObj?.mjOBJ_MESH?.value;
  const nmesh = typeof model?.nmesh === 'number' ? model.nmesh : 0;
  if (meshObjType !== undefined && typeof mujoco?.mj_id2name === 'function') {
    for (let m = 0; m < nmesh; m++) {
      if (mujoco.mj_id2name(model, meshObjType, m) === 'pelvis_contour_link') {
        return true;
      }
    }
  }
  return false;
}

/**
 * Classify a robot visual geom into a studio PBR role while preserving
 * chromatic/translucent parts and enforcing G1-specific hand & ankle blacking.
 */
export function classifyRobotPart({
  origRgba,
  bodyName = '',
  meshName = '',
  isG1 = false,
}: ClassifyRobotPartInput): RobotPartRole {
  const r = origRgba[0] ?? 0.7;
  const g = origRgba[1] ?? 0.7;
  const b = origRgba[2] ?? 0.7;
  const alpha = origRgba[3] ?? 1;
  if (alpha < 0.99) return 'translucent';

  const body = String(bodyName ?? '').toLowerCase();
  const mesh = String(meshName ?? '').toLowerCase();

  if (body.includes('rubber_hand') || mesh.includes('rubber_hand')) {
    return 'frame';
  }
  if (
    isG1 &&
    (/(?:^|_)hand(?:_|$)/.test(body) ||
      /(?:^|_)hand(?:_|$)/.test(mesh) ||
      body.includes('ankle_pitch_link') ||
      mesh.includes('ankle_pitch_link'))
  ) {
    return 'frame';
  }

  const maxRgb = Math.max(r, g, b);
  const minRgb = Math.min(r, g, b);
  if (maxRgb - minRgb >= 0.15) return 'chromatic';
  if (maxRgb >= 0.45) return 'shell';

  if (body === 'logo_link' || body.includes('logo') || mesh === 'logo_link' || mesh.includes('logo')) {
    return 'frame';
  }
  if (body === 'head_link' || body.includes('visor') || mesh === 'head_link' || mesh.includes('visor')) {
    return 'visor';
  }
  return 'frame';
}

/** Convenience G1-scoped wrapper for `classifyRobotPart`. */
export function classifyG1Part(
  origRgba: readonly number[] | Float32Array,
  meshOrBodyName?: string,
): RobotPartRole {
  return classifyRobotPart({
    origRgba,
    bodyName: meshOrBodyName,
    meshName: meshOrBodyName,
    isG1: true,
  });
}

/**
 * Apply a themed robot PBR spec to a `MeshStandardMaterial` while preserving
 * `opacityScale` (Post-Process Overlay mode) and `emissive` (body pick highlight).
 */
export function applyRobotMaterialSpec(
  material: THREE.MeshStandardMaterial,
  role: RobotPartRole,
  origRgba: readonly number[] | Float32Array,
  robotSpec: Record<RobotPartRole, RobotMaterialSpec>,
  envMap: THREE.Texture | null = null,
  opacityScale = 1,
): void {
  const spec = robotSpec[role];
  if (role === 'chromatic' || role === 'translucent') {
    material.color.setRGB(
      origRgba[0] ?? 0.7,
      origRgba[1] ?? 0.7,
      origRgba[2] ?? 0.7,
      THREE.SRGBColorSpace,
    );
  } else if (spec.color) {
    material.color.set(spec.color);
  }

  const baseAlpha = role === 'translucent' ? (origRgba[3] ?? 1) : 1;
  const effectiveAlpha = baseAlpha * opacityScale;
  material.transparent = effectiveAlpha < 0.999;
  material.opacity = effectiveAlpha;
  material.depthWrite = effectiveAlpha >= 0.999;

  material.metalness = spec.metalness;
  material.roughness = spec.roughness;
  material.envMapIntensity = spec.envMapIntensity;
  material.envMap = envMap;
  material.needsUpdate = true;
}

export const applyG1MaterialSpec = applyRobotMaterialSpec;

/** Snap a floor axis coordinate to integer multiples of the 2m tile width so dot-matrix never swims. */
export function snapFloorCoordinate(value: number, tileSize = 2): number {
  const v = Number.isFinite(value) ? value : 0;
  return Math.round(v / tileSize) * tileSize;
}

export function drawDotMatrixCanvas(canvas: HTMLCanvasElement, floorSpec: StudioFloorSpec): void {
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = floorSpec.base;
  ctx.fillRect(0, 0, 1024, 1024);

  // Deterministic subtle surface micro-grain.
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 6000; i++) {
    const x = rand() * 1024;
    const y = rand() * 1024;
    const v = rand() > 0.5 ? 255 : 0;
    ctx.fillStyle = `rgba(${v},${v},${v},0.02)`;
    ctx.fillRect(x, y, 2, 2);
  }

  // Crisp 1.0m grid across the 2.0m tile (include both 0 and 1024 seams for seamless RepeatWrapping).
  ctx.strokeStyle = floorSpec.grid;
  ctx.globalAlpha = 0.88;
  ctx.lineWidth = 3;
  for (const p0 of [0, 512, 1024]) {
    ctx.beginPath();
    ctx.moveTo(p0, 0);
    ctx.lineTo(p0, 1024);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p0);
    ctx.lineTo(1024, p0);
    ctx.stroke();
  }
  ctx.globalAlpha = 1.0;

  // Dot-matrix calibration markers every 0.25m (128px), wrapped at 1024 edges.
  for (let ix = 0; ix < 1024; ix += 128) {
    for (let iy = 0; iy < 1024; iy += 128) {
      const isMajor = ix % 512 === 0 && iy % 512 === 0;
      ctx.fillStyle = isMajor ? floorSpec.dotMajor : floorSpec.dotMinor;
      const radius = isMajor ? 6.2 : 3.6;
      ctx.beginPath();
      ctx.arc(ix, iy, radius, 0, Math.PI * 2);
      ctx.fill();
      if (ix === 0) {
        ctx.beginPath();
        ctx.arc(1024, iy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      if (iy === 0) {
        ctx.beginPath();
        ctx.arc(ix, 1024, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      if (ix === 0 && iy === 0) {
        ctx.beginPath();
        ctx.arc(1024, 1024, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

export function createDotMatrixFloorTexture(
  floorSpec: StudioFloorSpec,
  maxAnisotropy = 4,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  drawDotMatrixCanvas(canvas, floorSpec);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = Math.max(1, Math.min(8, maxAnisotropy || 1));
  texture.needsUpdate = true;
  return texture;
}

function createSpotlightTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(128, 128, 4, 128, 128, 128);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.38)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Tileable deterministic bead-blasted micro-grain bump texture for frosted
 * matte skeleton PBR (Node + browser safe, no DOM canvas dependency).
 */
export function createFrostedGrainTexture(size = 128): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < size * size; i++) {
    const grain = Math.max(0, Math.min(255, Math.round(128 + (nextRand() + nextRand() - 1) * 55)));
    const idx = i * 4;
    data[idx] = grain;
    data[idx + 1] = grain;
    data[idx + 2] = grain;
    data[idx + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  tex.needsUpdate = true;
  return tex;
}

/** Bake a Z-up studio room + 4-softbox PMREM environment map for PBR reflections. */
export function createStudioEnvMap(
  renderer: THREE.WebGLRenderer,
  iblSpec: StudioIblSpec,
): THREE.WebGLRenderTarget {
  const envScene = new THREE.Scene();
  const disposables: Array<{ dispose(): void }> = [];

  const roomGeo = new THREE.BoxGeometry(20, 20, 12);
  const roomMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(iblSpec.room),
    side: THREE.BackSide,
  });
  disposables.push(roomGeo, roomMat);
  envScene.add(new THREE.Mesh(roomGeo, roomMat));

  const addSoftbox = (
    w: number,
    h: number,
    pos: readonly [number, number, number],
    look: readonly [number, number, number],
    colorHex: string,
    mul: number,
    upVec?: readonly [number, number, number],
  ) => {
    const color = new THREE.Color(colorHex).multiplyScalar(mul);
    const geo = new THREE.PlaneGeometry(w, h);
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
    disposables.push(geo, mat);
    const mesh = new THREE.Mesh(geo, mat);
    if (upVec) {
      mesh.up.set(upVec[0], upVec[1], upVec[2]);
    }
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.lookAt(look[0], look[1], look[2]);
    envScene.add(mesh);
  };

  addSoftbox(12, 12, [0, 0, 5.9], [0, 0, 0], iblSpec.ceiling, 1.35);
  addSoftbox(5, 6, [5.5, -5.0, 4.2], [0, 0, 0.8], iblSpec.key, 2.6, [0, 0, 1]);
  addSoftbox(5, 5, [-6.0, -3.0, 2.5], [0, 0, 0.8], iblSpec.fill, 1.45, [0, 0, 1]);
  addSoftbox(7, 2.2, [-2.0, 6.5, 3.2], [0, 0, 0.8], iblSpec.rim, 2.2, [0, 0, 1]);

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const renderTarget = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();

  for (const item of disposables) {
    item.dispose();
  }

  return renderTarget;
}

/** Create the Z-up 3-point studio lighting rig (key, fill, rim, hemisphere) on `STAGE_LAYER`. */
export function createStudioLightRig(
  scene: THREE.Scene,
  lightsSpec: StudioThemeSpec['lights'],
  shadowMapSize = 2048,
): StudioLightRig {
  const hemi = new THREE.HemisphereLight(
    lightsSpec.hemi.sky,
    lightsSpec.hemi.ground,
    lightsSpec.hemi.intensity * STUDIO_LEGACY_LIGHT_SCALE,
  );
  hemi.position.set(0, 0, 1);
  hemi.layers.set(STAGE_LAYER);
  scene.add(hemi);

  const makeDirectional = (
    spec: StudioLightSpec,
    pos: readonly [number, number, number],
    target: readonly [number, number, number],
    castShadow: boolean,
  ) => {
    const light = new THREE.DirectionalLight(spec.color, spec.intensity * STUDIO_LEGACY_LIGHT_SCALE);
    light.position.set(pos[0], pos[1], pos[2]);
    light.target.position.set(target[0], target[1], target[2]);
    light.castShadow = castShadow;
    if (castShadow) {
      light.shadow.mapSize.set(shadowMapSize, shadowMapSize);
      light.shadow.camera.near = 0.5;
      light.shadow.camera.far = 16;
      light.shadow.camera.left = -4.2;
      light.shadow.camera.right = 4.2;
      light.shadow.camera.top = 4.2;
      light.shadow.camera.bottom = -4.2;
      light.shadow.bias = -0.0004;
      light.shadow.normalBias = 0.02;
      light.shadow.radius = 3;
    }
    light.layers.set(STAGE_LAYER);
    scene.add(light);
    scene.add(light.target);
    light.target.updateMatrixWorld();
    return light;
  };

  const key = makeDirectional(lightsSpec.key, [3.4, -3.2, 5.0], [0, 0, 0.65], true);
  const fill = makeDirectional(lightsSpec.fill, [-3.6, -1.8, 2.8], [0, 0, 0.7], false);
  const rim = makeDirectional(lightsSpec.rim, [-2.2, 3.5, 3.1], [0, 0, 0.85], false);

  const rig: StudioLightRig = { hemi, key, fill, rim };
  applyStudioLights(rig, lightsSpec);
  return rig;
}

export function applyStudioLights(
  rig: StudioLightRig,
  lightsSpec: StudioThemeSpec['lights'],
): void {
  rig.hemi.color.set(lightsSpec.hemi.sky);
  rig.hemi.groundColor.set(lightsSpec.hemi.ground);
  rig.hemi.intensity = lightsSpec.hemi.intensity * STUDIO_LEGACY_LIGHT_SCALE;

  rig.key.color.set(lightsSpec.key.color);
  rig.key.intensity = lightsSpec.key.intensity * STUDIO_LEGACY_LIGHT_SCALE;

  rig.fill.color.set(lightsSpec.fill.color);
  rig.fill.intensity = lightsSpec.fill.intensity * STUDIO_LEGACY_LIGHT_SCALE;

  rig.rim.color.set(lightsSpec.rim.color);
  rig.rim.intensity = lightsSpec.rim.intensity * STUDIO_LEGACY_LIGHT_SCALE;
}

/** Route an object subtree exclusively to the overlay composite pass (`OVERLAY_LAYER`). */
export function setOverlayLayer(object: THREE.Object3D): void {
  object.traverse((node) => {
    node.layers.set(OVERLAY_LAYER);
  });
}

export interface StudioVisualRigOptions {
  floor?: boolean;
  isMobile?: boolean;
}

/**
 * Unified Z-up 3D studio stage: seamless `SkyDome` + `FogExp2` horizon,
 * PMREM softbox IBL, anchor-tracking 3-point shadow lighting, 2m-snapped
 * dot-matrix `Reflector` floor, and isolated `OVERLAY_LAYER` lighting.
 */
export class StudioVisualRig {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly rootGroup: THREE.Group;
  private readonly skyDome: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly floor: Reflector | null = null;
  private spotlightTex: THREE.CanvasTexture | null = null;
  private readonly spotlightMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly overlayHemi: THREE.HemisphereLight;
  private readonly overlayDir: THREE.DirectionalLight;

  private horizonColor = new THREE.Color(STUDIO_THEMES.dark.horizon);
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private envTheme: AppTheme | null = null;
  private floorTexture: THREE.CanvasTexture | null = null;
  private floorTheme: AppTheme | null = null;
  private anchorX = 0;
  private anchorY = 0;
  private disposed = false;

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    options: StudioVisualRigOptions = {},
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.camera = camera;

    if (this.camera.far < 280) {
      this.camera.far = 280;
      this.camera.updateProjectionMatrix();
    }

    const isMobile = Boolean(options.isMobile);
    const shadowSize = isMobile ? 1024 : 2048;
    const reflectionSize = isMobile ? 256 : 512;

    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'StudioVisualRig';
    this.scene.add(this.rootGroup);

    this.skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(220, 24, 16),
      new THREE.MeshBasicMaterial({
        color: 0x000000,
        side: THREE.BackSide,
        fog: true,
        depthWrite: false,
      }),
    );
    this.skyDome.name = 'StudioSkyDome';
    this.skyDome.castShadow = false;
    this.skyDome.receiveShadow = false;
    this.skyDome.frustumCulled = false;
    this.skyDome.renderOrder = -2;
    this.skyDome.layers.set(STAGE_LAYER);
    this.rootGroup.add(this.skyDome);

    if (options.floor !== false && typeof document !== 'undefined') {
      const planeGeo = new THREE.PlaneGeometry(100, 100);
      const uv = planeGeo.attributes.uv;
      if (uv && uv.count === 4) {
        // Scaled 3x -> 300m x 300m floor; 150 tiles = exact 2.0m tile width.
        uv.setXY(0, 0, 150);
        uv.setXY(1, 150, 150);
        uv.setXY(2, 0, 0);
        uv.setXY(3, 150, 0);
        uv.needsUpdate = true;
      }

      this.floor = new Reflector(planeGeo, {
        textureWidth: reflectionSize,
        textureHeight: reflectionSize,
        clipBias: 0.003,
        multisample: 0,
        fog: true,
      });
      this.floor.name = 'StudioReflectorFloor';
      this.floor.scale.set(3, 3, 1);
      this.floor.position.set(0, 0, 0);
      this.floor.renderOrder = -1;
      this.floor.layers.set(STAGE_LAYER);
      this.rootGroup.add(this.floor);

      this.spotlightTex = createSpotlightTexture();
      this.spotlightMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(7.2, 7.2),
        new THREE.MeshBasicMaterial({
          map: this.spotlightTex,
          color: 0x8ab8fa,
          transparent: true,
          opacity: 0.026,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      this.spotlightMesh.name = 'StudioFloorSpotlight';
      this.spotlightMesh.position.set(0, 0, 0.0012);
      this.spotlightMesh.renderOrder = 0;
      this.spotlightMesh.visible = false;
      this.spotlightMesh.layers.set(STAGE_LAYER);
      this.rootGroup.add(this.spotlightMesh);
    }

    const initLights = STUDIO_THEMES.dark.lights;
    this.hemiLight = new THREE.HemisphereLight(
      initLights.hemi.sky,
      initLights.hemi.ground,
      initLights.hemi.intensity * STUDIO_LEGACY_LIGHT_SCALE,
    );
    this.hemiLight.name = 'StudioHemiLight';
    this.hemiLight.position.set(0, 0, 1);
    this.hemiLight.layers.set(STAGE_LAYER);
    this.rootGroup.add(this.hemiLight);

    const makeStudioDir = (
      name: string,
      spec: StudioLightSpec,
      pos: readonly [number, number, number],
      target: readonly [number, number, number],
      castShadow: boolean,
    ) => {
      const light = new THREE.DirectionalLight(spec.color, spec.intensity * STUDIO_LEGACY_LIGHT_SCALE);
      light.name = name;
      light.position.set(pos[0], pos[1], pos[2]);
      light.target.position.set(target[0], target[1], target[2]);
      light.castShadow = castShadow;
      if (castShadow) {
        light.shadow.mapSize.set(shadowSize, shadowSize);
        light.shadow.camera.near = 0.5;
        light.shadow.camera.far = 16;
        light.shadow.camera.left = -4.2;
        light.shadow.camera.right = 4.2;
        light.shadow.camera.top = 4.2;
        light.shadow.camera.bottom = -4.2;
        light.shadow.bias = -0.0004;
        light.shadow.normalBias = 0.02;
        light.shadow.radius = 3;
      }
      light.layers.set(STAGE_LAYER);
      this.rootGroup.add(light);
      this.rootGroup.add(light.target);
      light.target.updateMatrixWorld();
      return light;
    };

    this.keyLight = makeStudioDir('StudioKeyLight', initLights.key, [3.4, -3.2, 5.0], [0, 0, 0.65], true);
    this.fillLight = makeStudioDir('StudioFillLight', initLights.fill, [-3.6, -1.8, 2.8], [0, 0, 0.7], false);
    this.rimLight = makeStudioDir('StudioRimLight', initLights.rim, [-2.2, 3.5, 3.1], [0, 0, 0.85], false);

    // Dedicated Pass-2 lights strictly scoped to OVERLAY_LAYER so 3D keypoint overlays remain shaded.
    this.overlayHemi = new THREE.HemisphereLight(0xffffff, 0x586270, 1.4);
    this.overlayHemi.name = 'StudioOverlayHemiLight';
    this.overlayHemi.position.set(0, 0, 1);
    this.overlayHemi.layers.set(OVERLAY_LAYER);
    this.rootGroup.add(this.overlayHemi);

    this.overlayDir = new THREE.DirectionalLight(0xffffff, 1.1);
    this.overlayDir.name = 'StudioOverlayDirLight';
    this.overlayDir.position.set(3, -2.5, 5);
    this.overlayDir.castShadow = false;
    this.overlayDir.layers.set(OVERLAY_LAYER);
    this.rootGroup.add(this.overlayDir);
  }

  get backgroundColor(): THREE.Color {
    return this.horizonColor;
  }

  get envTexture(): THREE.Texture | null {
    return this.envTarget?.texture ?? null;
  }

  applyTheme(theme: AppTheme): void {
    if (this.disposed) return;

    const spec = STUDIO_THEMES[theme];
    this.horizonColor = new THREE.Color(spec.horizon);

    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.copy(this.horizonColor);
    } else {
      this.scene.background = this.horizonColor.clone();
    }
    this.scene.fog = new THREE.FogExp2(this.horizonColor.getHex(), spec.fogDensity);
    this.scene.fog.color.copy(this.horizonColor);
    this.skyDome.material.color.copy(this.horizonColor);

    if (this.envTheme !== theme || !this.envTarget) {
      if (this.floor) {
      this.floor.material.envMap = null;
    }
    this.envTarget?.dispose();
      this.envTarget = createStudioEnvMap(this.renderer, spec.ibl);
      this.envTheme = theme;
    }
    this.scene.environment = this.envTarget.texture;

    applyStudioLights(
      {
        hemi: this.hemiLight,
        key: this.keyLight,
        fill: this.fillLight,
        rim: this.rimLight,
      },
      spec.lights,
    );

    if (this.floor && typeof document !== 'undefined') {
      if (this.floorTheme !== theme || !this.floorTexture) {
        this.floorTexture?.dispose();
        const maxAniso = this.renderer.capabilities?.getMaxAnisotropy?.() ?? 4;
        this.floorTexture = createDotMatrixFloorTexture(spec.floor, maxAniso);
        this.floorTheme = theme;
      }
      this.floor.setFloorAppearance({
        texture: this.floorTexture,
        envMap: this.envTarget.texture,
        roughness: spec.floor.roughness,
        metalness: spec.floor.metalness,
        reflectivity: spec.floor.reflectivity,
        envMapIntensity: spec.floor.envMapIntensity,
        fog: true,
        fadeNear: spec.floor.fadeNear,
        fadeFar: spec.floor.fadeFar,
      });
    }

    if (this.spotlightMesh) {
      if (spec.floor.spotlight) {
        this.spotlightMesh.material.color.set(spec.floor.spotlight.color);
        this.spotlightMesh.material.opacity = spec.floor.spotlight.opacity;
        this.spotlightMesh.visible = true;
      } else {
        this.spotlightMesh.visible = false;
      }
    }

    this.updateAnchor(this.anchorX, this.anchorY);
  }

  /**
   * Keep SkyDome, 2048px key shadow frustum, spotlight, and 2m-snapped
   * dot-matrix reflector aligned around `(x, y)` in Z-up world coordinates.
   */
  updateAnchor(x = 0, y = 0): void {
    if (this.disposed) return;
    const ax = Number.isFinite(x) ? x : 0;
    const ay = Number.isFinite(y) ? y : 0;
    this.anchorX = ax;
    this.anchorY = ay;

    this.skyDome.position.set(ax, ay, 0);
    if (this.spotlightMesh) {
      this.spotlightMesh.position.set(ax, ay, 0.0012);
    }

    this.keyLight.position.set(ax + 3.4, ay - 3.2, 5.0);
    this.keyLight.target.position.set(ax, ay, 0.65);
    this.keyLight.target.updateMatrixWorld();

    this.fillLight.position.set(ax - 3.6, ay - 1.8, 2.8);
    this.fillLight.target.position.set(ax, ay, 0.7);
    this.fillLight.target.updateMatrixWorld();

    this.rimLight.position.set(ax - 2.2, ay + 3.5, 3.1);
    this.rimLight.target.position.set(ax, ay, 0.85);
    this.rimLight.target.updateMatrixWorld();

    if (this.floor) {
      this.floor.position.set(snapFloorCoordinate(ax), snapFloorCoordinate(ay), 0);
      this.floor.setAnchorXY(ax, ay);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.floor) {
      this.floor.material.envMap = null;
    }
    this.envTarget?.dispose();
    this.envTarget = null;
    if (this.scene.environment) {
      this.scene.environment = null;
    }

    this.floorTexture?.dispose();
    this.floorTexture = null;
    this.spotlightTex?.dispose();
    this.spotlightTex = null;

    this.floor?.dispose();
    this.floor?.geometry.dispose();

    this.skyDome.geometry.dispose();
    this.skyDome.material.dispose();

    this.spotlightMesh?.geometry.dispose();
    this.spotlightMesh?.material.dispose();

    this.rootGroup.removeFromParent();
  }
}
