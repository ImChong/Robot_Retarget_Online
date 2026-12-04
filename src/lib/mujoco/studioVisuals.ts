/**
 * Studio PBR materials, Z-up PMREM softbox IBL, and 3-point lighting for
 * Unitree G1 models, aligned with `ImChong/ImChong.github.io#140` and
 * `ImChong/Robot_Learning_Sim2Sim_Online`.
 *
 * Kept pure (Three.js + types only, no Vue/DOM runtime imports) so unit tests
 * can exercise part classification and material setup directly in Node.
 */

import * as THREE from 'three';
import type { AppTheme } from '@/composables/useAppTheme';
import type { RobotModel } from './runtime';

/** Stage pass: floor, background, fog, BVH skeleton, non-studio robots, shadow casters, raycasting. */
export const STAGE_LAYER = 0;
/** Studio pass: Unitree G1 meshes + 3-point studio light rig. */
export const STUDIO_LAYER = 1;
/** Overlay pass: transparent/unlit helpers composited after Stage and Studio passes. */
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
  toneMappingExposure: number;
  robot: Record<RobotPartRole, RobotMaterialSpec>;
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

export const STUDIO_THEMES: Record<AppTheme, StudioThemeSpec> = {
  light: {
    toneMappingExposure: 1.0,
    robot: {
      shell: { color: '#c4c9d1', metalness: 0.38, roughness: 0.3, envMapIntensity: 0.92 },
      frame: { color: '#191c22', metalness: 0.22, roughness: 0.46, envMapIntensity: 0.65 },
      visor: { color: '#14171c', metalness: 0.26, roughness: 0.28, envMapIntensity: 0.85 },
      chromatic: { metalness: 0.22, roughness: 0.36, envMapIntensity: 0.85 },
      translucent: { metalness: 0.1, roughness: 0.25, envMapIntensity: 0.6 },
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
    toneMappingExposure: 1.04,
    robot: {
      shell: { color: '#e6e5e0', metalness: 0.24, roughness: 0.34, envMapIntensity: 0.88 },
      frame: { color: '#1f1f1f', metalness: 0.16, roughness: 0.52, envMapIntensity: 0.65 },
      visor: { color: '#181818', metalness: 0.24, roughness: 0.28, envMapIntensity: 0.85 },
      chromatic: { metalness: 0.22, roughness: 0.36, envMapIntensity: 0.85 },
      translucent: { metalness: 0.1, roughness: 0.25, envMapIntensity: 0.6 },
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
 * Classify a Unitree G1 mesh geom into a visual PBR role matching `ImChong.github.io#140`:
 * - `*_rubber_hand`, Dex3 `*_hand_*`, and `*_ankle_pitch_link` -> matte-satin charcoal `frame`
 * - `logo_link` / `*logo*` -> matte-satin charcoal `frame`
 * - `head_link` / `*visor*` -> glossy dark `visor`
 * - non-neutral chromatic colors -> `chromatic` (preserving original color)
 * - bright neutral parts -> satin `shell`; dark neutral parts -> `frame`
 */
export function classifyG1Part(
  origRgba: readonly number[] | Float32Array,
  meshOrBodyName?: string,
): RobotPartRole {
  const r = origRgba[0] ?? 0.7;
  const g = origRgba[1] ?? 0.7;
  const b = origRgba[2] ?? 0.7;
  const alpha = origRgba[3] ?? 1;
  if (alpha < 0.99) return 'translucent';

  const name = String(meshOrBodyName ?? '').toLowerCase();
  if (/(?:^|_)hand(?:_|$)/.test(name) || name.includes('ankle_pitch_link')) return 'frame';

  const maxRgb = Math.max(r, g, b);
  const minRgb = Math.min(r, g, b);
  if (maxRgb - minRgb >= 0.15) return 'chromatic';
  if (maxRgb >= 0.38) return 'shell';

  if (name === 'logo_link' || name.includes('logo')) return 'frame';
  if (name === 'head_link' || name.includes('visor')) return 'visor';
  return 'frame';
}

/**
 * Apply a themed G1 PBR spec to a `MeshStandardMaterial` while preserving
 * `opacityScale` (used by Post-Process Overlay mode) and `emissive` (body pick highlight).
 */
export function applyG1MaterialSpec(
  material: THREE.MeshStandardMaterial,
  role: RobotPartRole,
  origRgba: readonly number[] | Float32Array,
  robotSpec: Record<RobotPartRole, RobotMaterialSpec>,
  envMap: THREE.Texture | null,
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

/** Bake a Z-up studio room + 4-softbox PMREM environment map for Unitree G1 reflections. */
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

/** Create the Layer-1 Z-up 3-point studio lighting rig (key, fill, rim, hemisphere). */
export function createStudioLightRig(
  scene: THREE.Scene,
  lightsSpec: StudioThemeSpec['lights'],
): StudioLightRig {
  const hemi = new THREE.HemisphereLight(
    lightsSpec.hemi.sky,
    lightsSpec.hemi.ground,
    lightsSpec.hemi.intensity * STUDIO_LEGACY_LIGHT_SCALE,
  );
  hemi.position.set(0, 0, 1);
  hemi.layers.set(STUDIO_LAYER);
  scene.add(hemi);

  const makeDirectional = (
    spec: StudioLightSpec,
    pos: readonly [number, number, number],
    target: readonly [number, number, number],
  ) => {
    const light = new THREE.DirectionalLight(spec.color, spec.intensity * STUDIO_LEGACY_LIGHT_SCALE);
    light.position.set(pos[0], pos[1], pos[2]);
    light.target.position.set(target[0], target[1], target[2]);
    light.castShadow = false;
    light.layers.set(STUDIO_LAYER);
    scene.add(light);
    scene.add(light.target);
    light.target.updateMatrixWorld();
    return light;
  };

  const key = makeDirectional(lightsSpec.key, [3.4, -3.2, 5.0], [0, 0, 0.65]);
  const fill = makeDirectional(lightsSpec.fill, [-3.6, -1.8, 2.8], [0, 0, 0.7]);
  const rim = makeDirectional(lightsSpec.rim, [-2.2, 3.5, 3.1], [0, 0, 0.85]);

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
