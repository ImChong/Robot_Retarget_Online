import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  disposeRobotModel,
  loadRobotFromXmlString,
  removeVfsTree,
} from '../src/lib/mujoco/runtime';
import {
  OVERLAY_LAYER,
  STAGE_LAYER,
  STUDIO_LAYER,
  STUDIO_THEMES,
  classifyG1Part,
  isUnitreeG1Model,
} from '../src/lib/mujoco/studioVisuals';
import { buildRobotScene } from '../src/lib/mujoco/threeScene';
import { buildPlacementGizmo } from '../src/lib/viewport/placementGizmo';
import { buildKeypointCloud } from '../src/lib/viewport/skeletonView';
import { entryById, loadRobotFromDisk } from './robots/_utils';

function expectMaterialSpec(
  mat: THREE.MeshStandardMaterial,
  spec: { color?: string; metalness: number; roughness: number; envMapIntensity: number },
) {
  if (spec.color) {
    expect(`#${mat.color.getHexString()}`).toBe(spec.color.toLowerCase());
  }
  expect(mat.metalness).toBeCloseTo(spec.metalness, 6);
  expect(mat.roughness).toBeCloseTo(spec.roughness, 6);
  expect(mat.envMapIntensity).toBeCloseTo(spec.envMapIntensity, 6);
}

describe('Unitree G1 part-role classification (ImChong.github.io#140)', () => {
  it('classifies neutral shell, dark frame, chest logo, visor, hands (rubber & Dex3), and ankle pitch links', () => {
    expect(classifyG1Part([0.7, 0.7, 0.7, 1], 'torso_link')).toBe('shell');
    expect(classifyG1Part([0.7, 0.7, 0.7, 1], 'pelvis_contour_link')).toBe('shell');
    expect(classifyG1Part([0.7, 0.7, 0.7, 1], 'left_wrist_yaw_link')).toBe('shell');
    expect(classifyG1Part([0.2, 0.2, 0.2, 1], 'pelvis')).toBe('frame');
    expect(classifyG1Part([0.2, 0.2, 0.2, 1], 'logo_link')).toBe('frame');
    expect(classifyG1Part([0.2, 0.2, 0.2, 1], 'head_link')).toBe('visor');
    expect(classifyG1Part([0.7, 0.7, 0.7, 1], 'left_rubber_hand')).toBe('frame');
    expect(classifyG1Part([0.7, 0.7, 0.7, 1], 'right_rubber_hand')).toBe('frame');
    expect(classifyG1Part([0.7, 0.7, 0.7, 1], 'left_hand_palm_link')).toBe('frame');
    expect(classifyG1Part([0.7, 0.7, 0.7, 1], 'left_hand_thumb_0_link')).toBe('frame');
    expect(classifyG1Part([0.7, 0.7, 0.7, 1], 'right_hand_index_1_link')).toBe('frame');
    expect(classifyG1Part([0.7, 0.7, 0.7, 1], 'right_hand_middle_1_link')).toBe('frame');
    expect(classifyG1Part([0.7, 0.7, 0.7, 1], 'left_ankle_pitch_link')).toBe('frame');
    expect(classifyG1Part([0.7, 0.7, 0.7, 1], 'right_ankle_pitch_link')).toBe('frame');
  });

  it('preserves chromatic and translucent parts', () => {
    expect(classifyG1Part([0.85, 0.2, 0.2, 1], 'custom_trim')).toBe('chromatic');
    expect(classifyG1Part([0.7, 0.7, 0.7, 0.5], 'custom_glass')).toBe('translucent');
  });
});

describe('Unitree G1 studio robot scene', () => {
  it('applies Dark/Light PBR materials, layer isolation, highlight safety, and opacity to unitree_g1', async () => {
    const entry = entryById('unitree_g1');
    const robot = await loadRobotFromDisk(entry);
    const scene = buildRobotScene(robot, 'dark');
    try {
      expect(isUnitreeG1Model(robot)).toBe(true);
      expect(scene.usesStudioLighting).toBe(true);

      const torsoMeshes = scene.bodyGroups.get(robot.bodyIds.get('torso_link')!)!.children as THREE.Mesh[];
      const pelvisMeshes = scene.bodyGroups.get(robot.bodyIds.get('pelvis')!)!.children as THREE.Mesh[];
      const leftAnkleMeshes = scene.bodyGroups.get(robot.bodyIds.get('left_ankle_pitch_link')!)!
        .children as THREE.Mesh[];
      const rightAnkleMeshes = scene.bodyGroups.get(robot.bodyIds.get('right_ankle_pitch_link')!)!
        .children as THREE.Mesh[];
      const leftHandMeshes = scene.bodyGroups.get(robot.bodyIds.get('left_rubber_hand')!)!
        .children as THREE.Mesh[];
      const rightHandMeshes = scene.bodyGroups.get(robot.bodyIds.get('right_rubber_hand')!)!
        .children as THREE.Mesh[];

      // Every G1 mesh participates in Stage (shadow/raycast) AND Studio (PBR pass), with self-shadowing disabled.
      scene.root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          expect(mesh.castShadow).toBe(true);
          expect(mesh.receiveShadow).toBe(false);
          expect(mesh.layers.isEnabled(STAGE_LAYER)).toBe(true);
          expect(mesh.layers.isEnabled(STUDIO_LAYER)).toBe(true);
        }
      });

      const dark = STUDIO_THEMES.dark.robot;
      // pelvis: [0]=pelvis (frame), [1]=pelvis_contour_link (shell)
      expectMaterialSpec(pelvisMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(pelvisMeshes[1].material as THREE.MeshStandardMaterial, dark.shell);
      // torso_link: [0]=torso_link (shell), [1]=logo_link (frame), [2]=head_link (visor)
      expectMaterialSpec(torsoMeshes[0].material as THREE.MeshStandardMaterial, dark.shell);
      expectMaterialSpec(torsoMeshes[1].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(torsoMeshes[2].material as THREE.MeshStandardMaterial, dark.visor);
      // rubber hands & ankle pitch links: frame
      expectMaterialSpec(leftHandMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(rightHandMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(leftAnkleMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(rightAnkleMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);

      // Materials must stay per-geom so body highlight tinting does not bleed across bodies.
      const torsoId = robot.bodyIds.get('torso_link')!;
      scene.setHighlightedBody(torsoId);
      expect((torsoMeshes[0].material as THREE.MeshStandardMaterial).emissive.getHex()).not.toBe(0);
      expect((leftHandMeshes[0].material as THREE.MeshStandardMaterial).emissive.getHex()).toBe(0);
      expect((pelvisMeshes[0].material as THREE.MeshStandardMaterial).emissive.getHex()).toBe(0);

      // Shadow-only swap replaces materials temporarily and restores exact PBR materials + highlight.
      scene.setShadowOnlyMode(true);
      expect((torsoMeshes[0].material as THREE.Material).type).toBe('MeshBasicMaterial');
      scene.setShadowOnlyMode(false);
      expect((torsoMeshes[0].material as THREE.MeshStandardMaterial).emissive.getHex()).not.toBe(0);

      // Post-Process Overlay opacity survives theme switches.
      scene.setOpacity(0.32);
      expect((torsoMeshes[0].material as THREE.MeshStandardMaterial).opacity).toBeCloseTo(0.32, 6);
      expect((torsoMeshes[0].material as THREE.MeshStandardMaterial).transparent).toBe(true);
      expect((torsoMeshes[0].material as THREE.MeshStandardMaterial).depthWrite).toBe(false);
      expect(torsoMeshes[0].castShadow).toBe(false);

      const dummyEnv = new THREE.Texture();
      scene.applyStudioTheme('light', dummyEnv);
      const light = STUDIO_THEMES.light.robot;
      expectMaterialSpec(pelvisMeshes[0].material as THREE.MeshStandardMaterial, light.frame);
      expectMaterialSpec(pelvisMeshes[1].material as THREE.MeshStandardMaterial, light.shell);
      expectMaterialSpec(torsoMeshes[0].material as THREE.MeshStandardMaterial, light.shell);
      expectMaterialSpec(torsoMeshes[1].material as THREE.MeshStandardMaterial, light.frame);
      expectMaterialSpec(torsoMeshes[2].material as THREE.MeshStandardMaterial, light.visor);
      expectMaterialSpec(leftHandMeshes[0].material as THREE.MeshStandardMaterial, light.frame);
      expectMaterialSpec(leftAnkleMeshes[0].material as THREE.MeshStandardMaterial, light.frame);
      expect((torsoMeshes[0].material as THREE.MeshStandardMaterial).envMap).toBe(dummyEnv);
      expect((torsoMeshes[0].material as THREE.MeshStandardMaterial).opacity).toBeCloseTo(0.32, 6);
      expect((torsoMeshes[0].material as THREE.MeshStandardMaterial).emissive.getHex()).not.toBe(0);
      expect(torsoMeshes[0].castShadow).toBe(false);

      scene.setOpacity(1.0);
      expect((torsoMeshes[0].material as THREE.MeshStandardMaterial).opacity).toBe(1);
      expect((torsoMeshes[0].material as THREE.MeshStandardMaterial).transparent).toBe(false);
      expect((torsoMeshes[0].material as THREE.MeshStandardMaterial).depthWrite).toBe(true);
      expect(torsoMeshes[0].castShadow).toBe(true);
      scene.setHighlightedBody(null);
      expect((torsoMeshes[0].material as THREE.MeshStandardMaterial).emissive.getHex()).toBe(0);
      dummyEnv.dispose();
    } finally {
      scene.dispose();
      disposeRobotModel(robot);
      removeVfsTree(robot.mujoco, `/working/test_${entry.id}`);
    }
  });

  it('resolves MuJoCo material RGBA (mat_rgba) for unitree_g1_with_hands', async () => {
    const entry = entryById('unitree_g1_with_hands');
    const robot = await loadRobotFromDisk(entry);
    const scene = buildRobotScene(robot, 'dark');
    try {
      expect(isUnitreeG1Model(robot)).toBe(true);
      expect(scene.usesStudioLighting).toBe(true);

      const dark = STUDIO_THEMES.dark.robot;
      const pelvisMeshes = scene.bodyGroups.get(robot.bodyIds.get('pelvis')!)!.children as THREE.Mesh[];
      const hipPitchMeshes = scene.bodyGroups.get(robot.bodyIds.get('left_hip_pitch_link')!)!
        .children as THREE.Mesh[];
      const anklePitchMeshes = scene.bodyGroups.get(robot.bodyIds.get('left_ankle_pitch_link')!)!
        .children as THREE.Mesh[];
      const ankleRollMeshes = scene.bodyGroups.get(robot.bodyIds.get('left_ankle_roll_link')!)!
        .children as THREE.Mesh[];
      const torsoMeshes = scene.bodyGroups.get(robot.bodyIds.get('torso_link')!)!.children as THREE.Mesh[];
      const leftWristMeshes = scene.bodyGroups.get(robot.bodyIds.get('left_wrist_yaw_link')!)!
        .children as THREE.Mesh[];
      const leftThumbMeshes = scene.bodyGroups.get(robot.bodyIds.get('left_hand_thumb_0_link')!)!
        .children as THREE.Mesh[];
      const leftIndexMeshes = scene.bodyGroups.get(robot.bodyIds.get('left_hand_index_1_link')!)!
        .children as THREE.Mesh[];
      const rightMiddleMeshes = scene.bodyGroups.get(robot.bodyIds.get('right_hand_middle_1_link')!)!
        .children as THREE.Mesh[];

      // pelvis: material="black" mesh="pelvis" + default material="metal" mesh="pelvis_contour_link"
      expectMaterialSpec(pelvisMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(pelvisMeshes[1].material as THREE.MeshStandardMaterial, dark.shell);
      expectMaterialSpec(hipPitchMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(anklePitchMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(ankleRollMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      // torso_link: [0]=torso_link (shell), [1]=logo_link (frame), [2]=head_link (visor)
      expectMaterialSpec(torsoMeshes[0].material as THREE.MeshStandardMaterial, dark.shell);
      expectMaterialSpec(torsoMeshes[1].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(torsoMeshes[2].material as THREE.MeshStandardMaterial, dark.visor);
      // wrists stay satin shell while Dex3 palms and fingers are black frame
      expectMaterialSpec(leftWristMeshes[0].material as THREE.MeshStandardMaterial, dark.shell);
      expectMaterialSpec(leftWristMeshes[1].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(leftThumbMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(leftIndexMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(rightMiddleMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);

      scene.applyStudioTheme('light', null);
      const light = STUDIO_THEMES.light.robot;
      expectMaterialSpec(leftWristMeshes[0].material as THREE.MeshStandardMaterial, light.shell);
      expectMaterialSpec(leftWristMeshes[1].material as THREE.MeshStandardMaterial, light.frame);
      expectMaterialSpec(leftThumbMeshes[0].material as THREE.MeshStandardMaterial, light.frame);
      expectMaterialSpec(leftIndexMeshes[0].material as THREE.MeshStandardMaterial, light.frame);
      expectMaterialSpec(rightMiddleMeshes[0].material as THREE.MeshStandardMaterial, light.frame);
    } finally {
      scene.dispose();
      disposeRobotModel(robot);
      removeVfsTree(robot.mujoco, `/working/test_${entry.id}`);
    }
  });

  it('detects Gallery/custom G1 URDF models via merged pelvis_contour_link mesh name', async () => {
    const MERGED_G1_XML = `<mujoco model="custom_g1_urdf">
  <asset>
    <mesh name="pelvis_contour_link" vertex="0 0 0  0.1 0 0  0 0.1 0  0 0 0.1" face="0 1 2  0 2 3"/>
  </asset>
  <worldbody>
    <body name="pelvis" pos="0 0 0.8">
      <freejoint name="pelvis"/>
      <geom type="mesh" mesh="pelvis_contour_link" contype="0" conaffinity="0" rgba="0.7 0.7 0.7 1"/>
    </body>
  </worldbody>
</mujoco>`;
    const robot = await loadRobotFromXmlString('__custom__', MERGED_G1_XML);
    const scene = buildRobotScene(robot, 'dark');
    try {
      expect(robot.bodyIds.has('pelvis_contour_link')).toBe(false);
      expect(isUnitreeG1Model(robot)).toBe(true);
      expect(scene.usesStudioLighting).toBe(true);
    } finally {
      scene.dispose();
      disposeRobotModel(robot);
      removeVfsTree(robot.mujoco, '/working/__custom__.xml');
    }
  });

  it('leaves non-G1 robots on default Stage lighting and self-shadowing', async () => {
    const entry = entryById('unitree_go2');
    const robot = await loadRobotFromDisk(entry);
    const scene = buildRobotScene(robot, 'dark');
    try {
      expect(isUnitreeG1Model(robot)).toBe(false);
      expect(scene.usesStudioLighting).toBe(false);
      let meshCount = 0;
      scene.root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          meshCount++;
          const mesh = obj as THREE.Mesh;
          expect(mesh.receiveShadow).toBe(true);
          expect(mesh.layers.isEnabled(STAGE_LAYER)).toBe(true);
          expect(mesh.layers.isEnabled(STUDIO_LAYER)).toBe(false);
        }
      });
      expect(meshCount).toBeGreaterThan(0);
    } finally {
      scene.dispose();
      disposeRobotModel(robot);
      removeVfsTree(robot.mujoco, `/working/test_${entry.id}`);
    }
  });
});

describe('overlay layer routing', () => {
  it('places visible gizmo meshes on OVERLAY_LAYER while keeping hit pads on STAGE_LAYER', () => {
    const gizmo = buildPlacementGizmo(0.4);
    const scene = new THREE.Scene();
    scene.add(gizmo.root);
    gizmo.place(1, 2, 0);

    let visibleCount = 0;
    let padCount = 0;
    gizmo.root.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      if (obj.userData.handle) {
        padCount++;
        expect(obj.layers.isEnabled(STAGE_LAYER)).toBe(true);
        expect(obj.layers.isEnabled(OVERLAY_LAYER)).toBe(false);
      } else {
        visibleCount++;
        expect(obj.layers.isEnabled(OVERLAY_LAYER)).toBe(true);
        expect(obj.layers.isEnabled(STAGE_LAYER)).toBe(false);
      }
    });
    expect(visibleCount).toBeGreaterThan(0);
    expect(padCount).toBeGreaterThan(0);

    const hit = gizmo.handleAt(
      new THREE.Raycaster(new THREE.Vector3(1.62, 2, 5), new THREE.Vector3(0, 0, -1)),
    );
    expect(hit?.handle).toBe('x');
    gizmo.dispose();
  });

  it('places human keypoint cloud spheres on OVERLAY_LAYER', () => {
    const cloud = buildKeypointCloud(['Hips', 'Head']);
    let count = 0;
    cloud.root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        count++;
        expect(obj.layers.isEnabled(OVERLAY_LAYER)).toBe(true);
        expect(obj.layers.isEnabled(STAGE_LAYER)).toBe(false);
      }
    });
    expect(count).toBe(2);
    cloud.dispose();
  });
});
