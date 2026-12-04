/**
 * BVHView-style skeleton rendering: capsule bones + joint spheres, built as a
 * three.js hierarchy mirroring the BVH joint tree (three.js does the FK).
 *
 * The BVH file is Y-up in arbitrary units; a wrapper group rotates it into the
 * Z-up world and scales it to meters.
 */

import * as THREE from 'three';
import type { AppTheme } from '@/composables/useAppTheme';
import { estimateSkeletonSize, isDecorJoint, type BvhAnim } from '../bvh/parse';
import {
  STUDIO_THEMES,
  createFrostedGrainTexture,
  setOverlayLayer,
  type SkeletonMaterialSpec,
} from '../mujoco/studioVisuals';
import { blendKeypoints, frameBlendIndices } from './poseBlend';
import { firstVisibleHit } from './scenePick';

function applySkeletonMaterialSpec(
  mat: THREE.MeshStandardMaterial,
  spec: SkeletonMaterialSpec,
  envMap: THREE.Texture | null = null,
  bumpMap: THREE.Texture | null = null,
): void {
  mat.color.set(spec.color);
  mat.emissive.set(spec.emissive ?? '#000000');
  mat.metalness = spec.metalness;
  mat.roughness = spec.roughness;
  mat.envMapIntensity = spec.envMapIntensity;
  mat.envMap = envMap;
  const bumpScale = spec.bumpScale ?? 0;
  mat.bumpMap = bumpScale > 0 ? bumpMap : null;
  mat.bumpScale = bumpScale;
  mat.needsUpdate = true;
}

export interface SkeletonView {
  root: THREE.Group;
  setFrame(frame: number): void;
  /** Interpolate between adjacent frames for smooth playback. */
  setFrameBlend(frame: number): void;
  setSelected(jointIndex: number | null): void;
  /** Update skeleton PBR materials & IBL when the app theme changes. */
  applyTheme(theme: AppTheme, envMap?: THREE.Texture | null): void;
  /** Extra yaw (radians) about world Z applied after the Y-up→Z-up rotation. */
  setYaw(radians: number): void;
  /** Keep a joint at a fixed world position (call after setFrame). */
  lockJointToWorld(jointIndex: number, anchor: THREE.Vector3): void;
  /** world position of a joint (after wrapper transform) */
  getJointWorldPos(jointIndex: number, out: THREE.Vector3): THREE.Vector3;
  getJointWorldQuat(jointIndex: number, out: THREE.Quaternion): THREE.Quaternion;
  /** Joint drawn as a visible sphere (virtual / decor joints are hidden). */
  isJointShown(jointIndex: number): boolean;
  /**
   * The joint under a ray: a hit on a joint sphere gives that joint, a hit on a
   * bone gives whichever end of the bone is nearer the hit point.
   */
  pickJoint(raycaster: THREE.Raycaster): { joint: number; distance: number } | null;
  dispose(): void;
}

export function buildSkeletonView(
  anim: BvhAnim,
  unitScale: number,
  initialTheme: AppTheme = 'dark',
): SkeletonView {
  const root = new THREE.Group();
  root.name = 'bvh-skeleton';
  const coord = new THREE.Group();
  coord.name = 'bvh-coord';
  // Y-up (BVH) -> Z-up (world): rotate +90° about X, then scale units -> meters.
  coord.rotation.x = Math.PI / 2;
  coord.scale.setScalar(unitScale);
  root.add(coord);

  const J = anim.joints.length;
  const jointGroups: THREE.Group[] = [];
  const materials: THREE.Material[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  const jointSpheres: THREE.Mesh[] = [];
  const lockTmp = new THREE.Vector3();

  // Bone thickness relative to standing height (file units); use FK extent so
  // LAFAN1 root world offsets do not inflate capsule/sphere size.
  const skeletonSize = estimateSkeletonSize(anim);
  const boneRadius = Math.max(skeletonSize * 0.022, 1e-6);

  const frostedBumpMap = createFrostedGrainTexture();
  const boneMat = new THREE.MeshStandardMaterial();
  const jointMat = new THREE.MeshStandardMaterial();
  const selectMat = new THREE.MeshStandardMaterial();
  function applyTheme(theme: AppTheme, envMap: THREE.Texture | null = null) {
    const skSpec = STUDIO_THEMES[theme].skeleton;
    applySkeletonMaterialSpec(boneMat, skSpec.bone, envMap, frostedBumpMap);
    applySkeletonMaterialSpec(jointMat, skSpec.joint, envMap, frostedBumpMap);
    applySkeletonMaterialSpec(selectMat, skSpec.selected, envMap, frostedBumpMap);
  }
  applyTheme(initialTheme);
  materials.push(boneMat, jointMat, selectMat);

  const sphereGeo = new THREE.SphereGeometry(boneRadius * 1.45, 16, 12);
  geometries.push(sphereGeo);

  for (let j = 0; j < J; j++) {
    const group = new THREE.Group();
    group.name = anim.joints[j].name;
    jointGroups.push(group);
    const parent = anim.joints[j].parent;
    if (parent < 0) coord.add(group);
    else jointGroups[parent].add(group);

    const sphere = new THREE.Mesh(sphereGeo, jointMat);
    sphere.castShadow = true;
    if (isDecorJoint(anim.joints[j].name)) sphere.visible = false;
    group.add(sphere);
    jointSpheres.push(sphere);
  }

  // Bones: capsule from each joint to its parent, attached to the parent group.
  const addBone = (parentIdx: number, offset: [number, number, number]) => {
    const len = Math.hypot(offset[0], offset[1], offset[2]);
    if (len < 1e-9) return;
    const capGeo = new THREE.CapsuleGeometry(boneRadius, len, 6, 14);
    geometries.push(capGeo);
    const bone = new THREE.Mesh(capGeo, boneMat);
    bone.castShadow = true;
    // Capsule axis is +Y; orient it along the offset, centered at the midpoint.
    const dir = new THREE.Vector3(offset[0], offset[1], offset[2]).normalize();
    bone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    bone.position.set(offset[0] / 2, offset[1] / 2, offset[2] / 2);
    jointGroups[parentIdx].add(bone);
  };

  for (let j = 0; j < J; j++) {
    const parent = anim.joints[j].parent;
    if (parent < 0 || isDecorJoint(anim.joints[j].name)) continue;
    addBone(parent, anim.joints[j].offset);
  }
  for (const es of anim.endSites) {
    if (es.parent < 0) continue;
    const parentName = anim.joints[es.parent].name;
    if (isDecorJoint(parentName)) continue;
    addBone(es.parent, es.offset);
  }

  const qA = new THREE.Quaternion();
  const qB = new THREE.Quaternion();
  const qBlend = new THREE.Quaternion();

  function setFrame(frame: number) {
    const f = Math.max(0, Math.min(Math.floor(frame), anim.frameCount - 1));
    for (let j = 0; j < J; j++) {
      const pBase = (f * J + j) * 3;
      const qBase = (f * J + j) * 4;
      const group = jointGroups[j];
      group.position.set(
        anim.localPos[pBase],
        anim.localPos[pBase + 1],
        anim.localPos[pBase + 2],
      );
      group.quaternion.set(
        anim.localQuat[qBase + 1],
        anim.localQuat[qBase + 2],
        anim.localQuat[qBase + 3],
        anim.localQuat[qBase],
      );
    }
  }

  function setFrameBlend(frame: number) {
    const { f0, f1, t } = frameBlendIndices(frame, anim.frameCount);
    if (t < 1e-6 || f0 === f1) {
      setFrame(f0);
      return;
    }
    for (let j = 0; j < J; j++) {
      const p0 = (f0 * J + j) * 3;
      const p1 = (f1 * J + j) * 3;
      const q0 = (f0 * J + j) * 4;
      const q1 = (f1 * J + j) * 4;
      const group = jointGroups[j];
      group.position.set(
        anim.localPos[p0] * (1 - t) + anim.localPos[p1] * t,
        anim.localPos[p0 + 1] * (1 - t) + anim.localPos[p1 + 1] * t,
        anim.localPos[p0 + 2] * (1 - t) + anim.localPos[p1 + 2] * t,
      );
      qA.set(anim.localQuat[q0 + 1], anim.localQuat[q0 + 2], anim.localQuat[q0 + 3], anim.localQuat[q0]);
      qB.set(anim.localQuat[q1 + 1], anim.localQuat[q1 + 2], anim.localQuat[q1 + 3], anim.localQuat[q1]);
      qBlend.copy(qA).slerp(qB, t);
      group.quaternion.copy(qBlend);
    }
  }

  let selected: number | null = null;
  function setSelected(jointIndex: number | null) {
    if (selected !== null) jointSpheres[selected].material = jointMat;
    selected = jointIndex;
    if (selected !== null) jointSpheres[selected].material = selectMat;
  }

  function getJointWorldPos(jointIndex: number, out: THREE.Vector3): THREE.Vector3 {
    return jointGroups[jointIndex].getWorldPosition(out);
  }

  function getJointWorldQuat(jointIndex: number, out: THREE.Quaternion): THREE.Quaternion {
    return jointGroups[jointIndex].getWorldQuaternion(out);
  }

  function setYaw(radians: number) {
    root.rotation.z = radians;
  }

  const childJoints: number[][] = anim.joints.map(() => []);
  for (let j = 0; j < J; j++) {
    const parent = anim.joints[j].parent;
    if (parent >= 0) childJoints[parent].push(j);
  }
  const pickTmp = new THREE.Vector3();

  function isJointShown(jointIndex: number): boolean {
    return jointSpheres[jointIndex]?.visible ?? false;
  }

  function pickJoint(raycaster: THREE.Raycaster): { joint: number; distance: number } | null {
    const hit = firstVisibleHit(raycaster, root);
    if (!hit) return null;
    const owner = jointGroups.indexOf(hit.object.parent as THREE.Group);
    if (owner < 0) return null;
    if (hit.object === jointSpheres[owner]) return { joint: owner, distance: hit.distance };
    // A bone hangs off its parent joint's group; it ends at one of that joint's children.
    let best = -1;
    let bestD = Infinity;
    for (const j of [owner, ...childJoints[owner]]) {
      if (!isJointShown(j)) continue;
      const d = getJointWorldPos(j, pickTmp).distanceTo(hit.point);
      if (d < bestD) {
        bestD = d;
        best = j;
      }
    }
    return best < 0 ? null : { joint: best, distance: hit.distance };
  }

  function lockJointToWorld(jointIndex: number, anchor: THREE.Vector3) {
    root.position.set(0, 0, 0);
    root.updateMatrixWorld(true);
    getJointWorldPos(jointIndex, lockTmp);
    root.position.set(anchor.x - lockTmp.x, anchor.y - lockTmp.y, anchor.z - lockTmp.z);
  }

  function dispose() {
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    frostedBumpMap.dispose();
    root.removeFromParent();
  }

  setFrame(0);
  return {
    root,
    setFrame,
    setFrameBlend,
    setSelected,
    applyTheme,
    setYaw,
    lockJointToWorld,
    getJointWorldPos,
    getJointWorldQuat,
    isJointShown,
    pickJoint,
    dispose,
  };
}

/** Simple keypoint cloud + topology lines for the scaled human overlay. */
export interface KeypointCloud {
  root: THREE.Group;
  update(positions: Float32Array, frame: number, count: number): void;
  updateBlend(positions: Float32Array, frame: number, count: number, frameCount: number): void;
  dispose(): void;
}

export function buildKeypointCloud(names: string[], color = 0xef6c80): KeypointCloud {
  const root = new THREE.Group();
  root.name = 'human-keypoints';
  const K = names.length;
  const geo = new THREE.SphereGeometry(0.028, 12, 8);
  const mat = new THREE.MeshStandardMaterial({
    color,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    roughness: 0.4,
  });
  const spheres: THREE.Mesh[] = [];
  for (let k = 0; k < K; k++) {
    const s = new THREE.Mesh(geo, mat);
    setOverlayLayer(s);
    root.add(s);
    spheres.push(s);
  }

  const blendPos = new THREE.Vector3();

  function update(positions: Float32Array, frame: number, count: number) {
    for (let k = 0; k < Math.min(K, count); k++) {
      const base = (frame * count + k) * 3;
      spheres[k].position.set(positions[base], positions[base + 1], positions[base + 2]);
    }
  }

  function updateBlend(positions: Float32Array, frame: number, count: number, frameCount: number) {
    for (let k = 0; k < Math.min(K, count); k++) {
      blendKeypoints(blendPos, positions, count, frameCount, frame, k);
      spheres[k].position.copy(blendPos);
    }
  }

  function dispose() {
    geo.dispose();
    mat.dispose();
    root.removeFromParent();
  }

  return { root, update, updateBlend, dispose };
}
