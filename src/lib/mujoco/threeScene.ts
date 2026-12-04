/**
 * Build a three.js representation of a MuJoCo robot model (Z-up, no axis swap)
 * and update it from MjData body poses.
 *
 * Only visual geoms are rendered: contype==0 && conaffinity==0 && rgba.a > 0
 * (GMR robot XMLs mark visual geoms that way; collision geoms are skipped).
 */

import * as THREE from 'three';
import type { AppTheme } from '@/composables/useAppTheme';
import type { MjData, MjModel, RobotModel } from './runtime';
import { firstVisibleHit } from '../viewport/scenePick';
import {
  STUDIO_LAYER,
  STUDIO_THEMES,
  applyG1MaterialSpec,
  classifyG1Part,
  isUnitreeG1Model,
  type RobotPartRole,
} from './studioVisuals';

const GEOM_SPHERE = 2;
const GEOM_CAPSULE = 3;
const GEOM_ELLIPSOID = 4;
const GEOM_CYLINDER = 5;
const GEOM_BOX = 6;
const GEOM_MESH = 7;

/** Glow on a selected body; matches the skeleton's selected-joint emissive. */
const HIGHLIGHT_EMISSIVE = 0x8a4d00;

export interface RobotSceneObject {
  root: THREE.Group;
  bodyGroups: Map<number, THREE.Group>;
  readonly usesStudioLighting: boolean;
  update(data: MjData): void;
  setOpacity(alpha: number): void;
  /** Update studio PBR materials & IBL when the app theme changes (no-op for non-studio robots). */
  applyStudioTheme(theme: AppTheme, envMap: THREE.Texture | null): void;
  /** Swap materials for Stage-pass shadow casting without drawing studio shading on Layer 0. */
  setShadowOnlyMode(shadowOnly: boolean): void;
  /** Body (MuJoCo id) under a ray, from its visual geoms. */
  pickBody(raycaster: THREE.Raycaster): { bodyId: number; distance: number } | null;
  /** Tint one body's visual geoms as selected (null clears). */
  setHighlightedBody(bodyId: number | null): void;
  dispose(): void;
}

interface StudioMeshEntry {
  mesh: THREE.Mesh;
  role: RobotPartRole;
  origRgba: readonly [number, number, number, number];
  material: THREE.MeshStandardMaterial;
}

export function buildRobotScene(
  robot: RobotModel,
  initialTheme: AppTheme = 'dark',
): RobotSceneObject {
  const { mujoco, model } = robot;
  const useStudio = isUnitreeG1Model(robot);
  const root = new THREE.Group();
  root.name = `robot:${robot.id}`;

  const bodyGroups = new Map<number, THREE.Group>();
  const bodyMaterials = new Map<number, THREE.MeshStandardMaterial[]>();
  for (let b = 1; b < model.nbody; b++) {
    const group = new THREE.Group();
    group.name = robot.bodyNames[b];
    bodyGroups.set(b, group);
    bodyMaterials.set(b, []);
    root.add(group); // flat: world transforms come from data.xpos/xquat
  }

  const meshCache = new Map<number, THREE.BufferGeometry>();
  const materials: THREE.MeshStandardMaterial[] = [];
  const studioEntries: StudioMeshEntry[] = [];
  const shadowCasterMat = useStudio
    ? new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, toneMapped: false })
    : null;
  const initialStudioRobotSpec = STUDIO_THEMES[initialTheme].robot;
  const meshObjType = mujoco?.mjtObj?.mjOBJ_MESH?.value;

  const geomBodyid = model.geom_bodyid as Int32Array;
  const geomType = model.geom_type as Int32Array;
  const geomContype = model.geom_contype as Int32Array;
  const geomConaffinity = model.geom_conaffinity as Int32Array;
  const geomSize = model.geom_size as Float64Array;
  const geomPos = model.geom_pos as Float64Array;
  const geomQuat = model.geom_quat as Float64Array;
  const geomRgba = model.geom_rgba as Float32Array;
  const geomDataid = model.geom_dataid as Int32Array;
  const geomMatid = model.geom_matid as Int32Array | undefined;
  const matRgba = model.mat_rgba as Float32Array | undefined;

  for (let g = 0; g < model.ngeom; g++) {
    const b = geomBodyid[g];
    if (b === 0) continue; // worldbody geoms (none expected)
    if (geomContype[g] !== 0 || geomConaffinity[g] !== 0) continue; // collision geom

    const matId = useStudio && geomMatid && matRgba ? geomMatid[g] : -1;
    const origRgba: [number, number, number, number] =
      matId >= 0 && matRgba
        ? [
            matRgba[matId * 4],
            matRgba[matId * 4 + 1],
            matRgba[matId * 4 + 2],
            matRgba[matId * 4 + 3],
          ]
        : [
            geomRgba[g * 4],
            geomRgba[g * 4 + 1],
            geomRgba[g * 4 + 2],
            geomRgba[g * 4 + 3],
          ];
    const alpha = origRgba[3];
    if (alpha <= 0.001) continue;

    const type = geomType[g];
    const sx = geomSize[g * 3];
    const sy = geomSize[g * 3 + 1];
    const sz = geomSize[g * 3 + 2];

    let geometry: THREE.BufferGeometry | null = null;
    let scale: [number, number, number] | null = null;
    let partName = robot.bodyNames[b];
    switch (type) {
      case GEOM_SPHERE:
        geometry = new THREE.SphereGeometry(sx, 24, 16);
        break;
      // Capsule / cylinder sizes are (radius, half-length): MuJoCo's geom_size[1].
      case GEOM_CAPSULE: {
        const capsule = new THREE.CapsuleGeometry(sx, sy * 2, 8, 20);
        capsule.rotateX(Math.PI / 2); // three capsules are Y-aligned; MuJoCo wants Z
        geometry = capsule;
        break;
      }
      case GEOM_CYLINDER: {
        const cyl = new THREE.CylinderGeometry(sx, sx, sy * 2, 24);
        cyl.rotateX(Math.PI / 2);
        geometry = cyl;
        break;
      }
      case GEOM_ELLIPSOID:
        geometry = new THREE.SphereGeometry(1, 24, 16);
        scale = [sx, sy, sz];
        break;
      case GEOM_BOX:
        geometry = new THREE.BoxGeometry(sx * 2, sy * 2, sz * 2);
        break;
      case GEOM_MESH: {
        const meshId = geomDataid[g];
        geometry = meshCache.get(meshId) ?? null;
        if (!geometry) {
          geometry = buildMeshGeometry(model, meshId);
          meshCache.set(meshId, geometry);
        }
        if (meshObjType !== undefined && typeof mujoco?.mj_id2name === 'function') {
          partName = mujoco.mj_id2name(model, meshObjType, meshId) || partName;
        }
        break;
      }
      default:
        continue;
    }
    if (!geometry) continue;

    let material: THREE.MeshStandardMaterial;
    let role: RobotPartRole | null = null;
    if (useStudio) {
      role = classifyG1Part(origRgba, partName);
      material = new THREE.MeshStandardMaterial();
      applyG1MaterialSpec(material, role, origRgba, initialStudioRobotSpec, null, 1);
    } else {
      material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(origRgba[0], origRgba[1], origRgba[2]),
        transparent: alpha < 1,
        opacity: alpha,
        metalness: 0.25,
        roughness: 0.6,
      });
    }
    materials.push(material);
    bodyMaterials.get(b)?.push(material);

    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = !useStudio;
    if (useStudio && role) {
      mesh.layers.enable(STUDIO_LAYER);
      studioEntries.push({ mesh, role, origRgba, material });
    }
    mesh.position.set(geomPos[g * 3], geomPos[g * 3 + 1], geomPos[g * 3 + 2]);
    mesh.quaternion.set(
      geomQuat[g * 4 + 1],
      geomQuat[g * 4 + 2],
      geomQuat[g * 4 + 3],
      geomQuat[g * 4],
    );
    bodyGroups.get(b)?.add(mesh);
    if (scale) mesh.scale.set(scale[0], scale[1], scale[2]);
  }

  function update(data: MjData) {
    const xpos = data.xpos as Float64Array;
    const xquat = data.xquat as Float64Array;
    for (const [b, group] of bodyGroups) {
      group.position.set(xpos[b * 3], xpos[b * 3 + 1], xpos[b * 3 + 2]);
      group.quaternion.set(
        xquat[b * 4 + 1],
        xquat[b * 4 + 2],
        xquat[b * 4 + 3],
        xquat[b * 4],
      );
    }
  }

  let opacityScale = 1;

  function setOpacity(alphaScale: number) {
    opacityScale = alphaScale;
    if (useStudio) {
      for (const entry of studioEntries) {
        const baseAlpha = entry.role === 'translucent' ? entry.origRgba[3] : 1;
        const effectiveAlpha = baseAlpha * opacityScale;
        entry.material.transparent = effectiveAlpha < 0.999;
        entry.material.opacity = effectiveAlpha;
        entry.material.depthWrite = effectiveAlpha >= 0.999;
        entry.mesh.castShadow = opacityScale >= 0.99;
      }
      return;
    }
    for (const m of materials) {
      m.transparent = alphaScale < 1;
      m.opacity = alphaScale;
      m.depthWrite = alphaScale >= 1;
    }
  }

  function applyStudioTheme(theme: AppTheme, envMap: THREE.Texture | null) {
    if (!useStudio) return;
    const robotSpec = STUDIO_THEMES[theme].robot;
    for (const entry of studioEntries) {
      applyG1MaterialSpec(entry.material, entry.role, entry.origRgba, robotSpec, envMap, opacityScale);
      entry.mesh.castShadow = opacityScale >= 0.99;
    }
  }

  function setShadowOnlyMode(shadowOnly: boolean) {
    if (!useStudio || !shadowCasterMat) return;
    for (const entry of studioEntries) {
      entry.mesh.material = shadowOnly ? shadowCasterMat : entry.material;
    }
  }

  const bodyOfGroup = new Map([...bodyGroups].map(([b, group]) => [group, b]));
  function pickBody(raycaster: THREE.Raycaster): { bodyId: number; distance: number } | null {
    const hit = firstVisibleHit(raycaster, root);
    // Geom meshes sit directly in their body's group.
    const bodyId = hit ? bodyOfGroup.get(hit.object.parent as THREE.Group) : undefined;
    return hit && bodyId !== undefined ? { bodyId, distance: hit.distance } : null;
  }

  let highlighted: number | null = null;
  function tintBody(bodyId: number, hex: number) {
    for (const mat of bodyMaterials.get(bodyId) ?? []) {
      mat.emissive.setHex(hex);
    }
  }
  function setHighlightedBody(bodyId: number | null) {
    if (bodyId === highlighted) return;
    if (highlighted !== null) tintBody(highlighted, 0x000000);
    highlighted = bodyId;
    if (highlighted !== null) tintBody(highlighted, HIGHLIGHT_EMISSIVE);
  }

  function dispose() {
    for (const m of materials) m.dispose();
    shadowCasterMat?.dispose();
    for (const geo of meshCache.values()) geo.dispose();
    root.removeFromParent();
  }

  return {
    root,
    bodyGroups,
    usesStudioLighting: useStudio,
    update,
    setOpacity,
    applyStudioTheme,
    setShadowOnlyMode,
    pickBody,
    setHighlightedBody,
    dispose,
  };
}

function buildMeshGeometry(model: MjModel, meshId: number): THREE.BufferGeometry {
  const vertAdr = (model.mesh_vertadr as Int32Array)[meshId];
  const vertNum = (model.mesh_vertnum as Int32Array)[meshId];
  const faceAdr = (model.mesh_faceadr as Int32Array)[meshId];
  const faceNum = (model.mesh_facenum as Int32Array)[meshId];

  const verts = (model.mesh_vert as Float32Array).slice(vertAdr * 3, (vertAdr + vertNum) * 3);
  const normals = (model.mesh_normal as Float32Array).slice(
    vertAdr * 3,
    (vertAdr + vertNum) * 3,
  );
  for (let i = 0; i < normals.length; i += 3) {
    const nx = normals[i];
    const ny = normals[i + 1];
    const nz = normals[i + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-5) {
      normals[i] = nx / len;
      normals[i + 1] = ny / len;
      normals[i + 2] = nz / len;
    }
  }
  const faces = (model.mesh_face as Int32Array).slice(faceAdr * 3, (faceAdr + faceNum) * 3);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  // WebGL element indices must be unsigned; mesh_face comes as Int32Array.
  geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from(faces), 1));
  return geometry;
}
