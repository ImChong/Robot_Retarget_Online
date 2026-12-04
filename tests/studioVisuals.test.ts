import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { parseBvh } from '../src/lib/bvh/parse';
import {
  disposeRobotModel,
  loadRobotFromXmlString,
  removeVfsTree,
} from '../src/lib/mujoco/runtime';
import {
  OVERLAY_LAYER,
  STAGE_LAYER,
  STUDIO_THEMES,
  classifyG1Part,
  classifyRobotPart,
  createFrostedGrainTexture,
  drawDotMatrixCanvas,
  isUnitreeG1Model,
  snapFloorCoordinate,
} from '../src/lib/mujoco/studioVisuals';
import { buildRobotScene } from '../src/lib/mujoco/threeScene';
import { buildPlacementGizmo } from '../src/lib/viewport/placementGizmo';
import { buildKeypointCloud, buildSkeletonView } from '../src/lib/viewport/skeletonView';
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

describe('Studio themes & dot-matrix specs (Sim2Sim PR #193/#197)', () => {
  it('defines Proposal B dark and Proposal D+B light horizon, dot-matrix floor, robot, and skeleton specs', () => {
    expect(STUDIO_THEMES.dark.horizon).toBe('#1b1b1b');
    expect(STUDIO_THEMES.light.horizon).toBe('#eceae4');
    expect(STUDIO_THEMES.dark.floor.style).toBe('dot-matrix');
    expect(STUDIO_THEMES.light.floor.style).toBe('dot-matrix');
    expect(STUDIO_THEMES.dark.floor.spotlight?.color).toBe('#8ab8fa');
    expect(STUDIO_THEMES.light.floor.spotlight).toBeNull();
    expect(STUDIO_THEMES.dark.robot.shell.color).toBe('#e6e5e0');
    expect(STUDIO_THEMES.light.robot.shell.color).toBe('#c4c9d1');
    expect(STUDIO_THEMES.dark.skeleton.bone.color).toBe('#4e5664');
    expect(STUDIO_THEMES.light.skeleton.bone.color).toBe('#464d59');
  });

  it('snaps floor anchor coordinates to integer multiples of 2m tiles', () => {
    expect(snapFloorCoordinate(0)).toBe(0);
    expect(snapFloorCoordinate(0.9)).toBe(0);
    expect(snapFloorCoordinate(1.1)).toBe(2);
    expect(snapFloorCoordinate(-1.1)).toBe(-2);
    expect(snapFloorCoordinate(Number.NaN)).toBe(0);
  });

  it('applies Scheme A floor palette and draws seamless 1m grid + wrapped 0.25m dot matrix', () => {
    expect(STUDIO_THEMES.light.floor).toMatchObject({
      base: '#c9c6be',
      grid: '#8c8980',
      dotMinor: '#737068',
      dotMajor: '#47453f',
    });
    expect(STUDIO_THEMES.dark.floor).toMatchObject({
      base: '#16181c',
      grid: '#272e3b',
      dotMinor: '#3a4559',
      dotMajor: '#536382',
    });

    const rectCalls: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];
    const lineStrokes: Array<{
      x0: number;
      y0: number;
      x1: number;
      y1: number;
      strokeStyle: string;
      lineWidth: number;
      globalAlpha: number;
    }> = [];
    const arcFills: Array<{ x: number; y: number; r: number; fillStyle: string }> = [];

    let curMove: { x: number; y: number } | null = null;
    let curLine: { x: number; y: number } | null = null;
    let curArc: { x: number; y: number; r: number } | null = null;

    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      fillRect(x: number, y: number, w: number, h: number) {
        rectCalls.push({ x, y, w, h, fillStyle: String(this.fillStyle) });
      },
      beginPath() {
        curMove = null;
        curLine = null;
        curArc = null;
      },
      moveTo(x: number, y: number) {
        curMove = { x, y };
      },
      lineTo(x: number, y: number) {
        curLine = { x, y };
      },
      stroke() {
        if (curMove && curLine) {
          lineStrokes.push({
            x0: curMove.x,
            y0: curMove.y,
            x1: curLine.x,
            y1: curLine.y,
            strokeStyle: String(this.strokeStyle),
            lineWidth: this.lineWidth,
            globalAlpha: this.globalAlpha,
          });
        }
      },
      arc(x: number, y: number, r: number) {
        curArc = { x, y, r };
      },
      fill() {
        if (curArc) {
          arcFills.push({
            x: curArc.x,
            y: curArc.y,
            r: curArc.r,
            fillStyle: String(this.fillStyle),
          });
        }
      },
    };

    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: (type: string) => (type === '2d' ? ctx : null),
    } as unknown as HTMLCanvasElement;

    drawDotMatrixCanvas(mockCanvas, STUDIO_THEMES.dark.floor);

    expect(mockCanvas.width).toBe(1024);
    expect(mockCanvas.height).toBe(1024);
    expect(rectCalls[0]).toEqual({
      x: 0,
      y: 0,
      w: 1024,
      h: 1024,
      fillStyle: STUDIO_THEMES.dark.floor.base,
    });
    expect(ctx.globalAlpha).toBe(1);

    // 1.0m grid at [0, 512, 1024] vertically + horizontally = 6 strokes.
    expect(lineStrokes).toHaveLength(6);
    for (const s of lineStrokes) {
      expect(s.strokeStyle).toBe(STUDIO_THEMES.dark.floor.grid);
      expect(s.lineWidth).toBe(3);
      expect(s.globalAlpha).toBeCloseTo(0.88, 6);
    }
    expect(lineStrokes.map((s) => [s.x0, s.y0, s.x1, s.y1])).toEqual([
      [0, 0, 0, 1024],
      [0, 0, 1024, 0],
      [512, 0, 512, 1024],
      [0, 512, 1024, 512],
      [1024, 0, 1024, 1024],
      [0, 1024, 1024, 1024],
    ]);

    // Closed 9x9 lattice = 81 dots: 9 major (radius 6.2) + 72 minor (radius 3.6).
    expect(arcFills).toHaveLength(81);
    const majorDots = arcFills.filter((d) => d.fillStyle === STUDIO_THEMES.dark.floor.dotMajor);
    const minorDots = arcFills.filter((d) => d.fillStyle === STUDIO_THEMES.dark.floor.dotMinor);
    expect(majorDots).toHaveLength(9);
    expect(minorDots).toHaveLength(72);
    for (const d of majorDots) expect(d.r).toBeCloseTo(6.2, 6);
    for (const d of minorDots) expect(d.r).toBeCloseTo(3.6, 6);

    // Both major and minor dots wrap to 1024 edges for seamless RepeatWrapping.
    expect(minorDots).toContainEqual({ x: 1024, y: 128, r: 3.6, fillStyle: STUDIO_THEMES.dark.floor.dotMinor });
    expect(minorDots).toContainEqual({ x: 128, y: 1024, r: 3.6, fillStyle: STUDIO_THEMES.dark.floor.dotMinor });
    expect(majorDots).toContainEqual({ x: 1024, y: 0, r: 6.2, fillStyle: STUDIO_THEMES.dark.floor.dotMajor });
    expect(majorDots).toContainEqual({ x: 0, y: 1024, r: 6.2, fillStyle: STUDIO_THEMES.dark.floor.dotMajor });
    expect(majorDots).toContainEqual({ x: 1024, y: 1024, r: 6.2, fillStyle: STUDIO_THEMES.dark.floor.dotMajor });
  });
});

describe('Robot part-role classification', () => {
  it('classifies G1 neutral shell, dark frame, chest logo, visor, hands (rubber & Dex3), and ankle pitch links', () => {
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

  it('classifies non-G1 robots accurately while preserving chromatic and non-G1 ankle/hand links', () => {
    // Booster T1: 0.76 bright armor -> shell, 0.4 dark waist/legs -> frame
    expect(classifyRobotPart({ origRgba: [0.76, 0.76, 0.76, 1], bodyName: 'Trunk', isG1: false })).toBe('shell');
    expect(classifyRobotPart({ origRgba: [0.4, 0.4, 0.4, 1], bodyName: 'Waist', isG1: false })).toBe('frame');
    // Berkeley Humanoid Lite: non-G1 ankle pitch stays shell
    expect(
      classifyRobotPart({ origRgba: [0.7, 0.7, 0.7, 1], bodyName: 'leg_left_ankle_pitch', isG1: false }),
    ).toBe('shell');
    // Stanford ToddlerBot & PAL Talos chromatic colors are preserved
    expect(
      classifyRobotPart({ origRgba: [0.638, 0.791, 0.897, 1], bodyName: 'torso', isG1: false }),
    ).toBe('chromatic');
    expect(
      classifyRobotPart({ origRgba: [1.0, 0.5, 0.0, 1], bodyName: 'torso_2_link', isG1: false }),
    ).toBe('chromatic');
    // Unitree Go2 black frame vs metallic shell
    expect(classifyRobotPart({ origRgba: [0, 0, 0, 1], bodyName: 'base', isG1: false })).toBe('frame');
    expect(classifyRobotPart({ origRgba: [0.9, 0.95, 0.95, 1], bodyName: 'FL_hip', isG1: false })).toBe('shell');
    // Translucent parts stay translucent
    expect(classifyG1Part([0.7, 0.7, 0.7, 0.5], 'custom_glass')).toBe('translucent');
  });
});

describe('Universal studio robot scene', () => {
  it('applies Dark/Light PBR materials, Stage layer routing, highlight safety, and opacity to unitree_g1', async () => {
    const entry = entryById('unitree_g1');
    const robot = await loadRobotFromDisk(entry);
    const scene = buildRobotScene(robot, 'dark');
    try {
      expect(isUnitreeG1Model(robot)).toBe(true);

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

      // Every robot mesh participates in unified Stage pass (Layer 0) without noisy self-shadowing.
      scene.root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          expect(mesh.castShadow).toBe(true);
          expect(mesh.receiveShadow).toBe(false);
          expect(mesh.layers.isEnabled(STAGE_LAYER)).toBe(true);
          expect(mesh.layers.isEnabled(OVERLAY_LAYER)).toBe(false);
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

      expectMaterialSpec(pelvisMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(pelvisMeshes[1].material as THREE.MeshStandardMaterial, dark.shell);
      expectMaterialSpec(hipPitchMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(anklePitchMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(ankleRollMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(torsoMeshes[0].material as THREE.MeshStandardMaterial, dark.shell);
      expectMaterialSpec(torsoMeshes[1].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(torsoMeshes[2].material as THREE.MeshStandardMaterial, dark.visor);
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

  it('applies unified studio PBR materials across non-G1 robots (Go2, Booster T1, Stanford Toddy)', async () => {
    const dark = STUDIO_THEMES.dark.robot;
    const light = STUDIO_THEMES.light.robot;

    // 1. Unitree Go2 (mat_rgba black + metallic/gray -> frame + shell)
    const go2Entry = entryById('unitree_go2');
    const go2 = await loadRobotFromDisk(go2Entry);
    const go2Scene = buildRobotScene(go2, 'dark');
    try {
      expect(isUnitreeG1Model(go2)).toBe(false);
      const baseMeshes = go2Scene.bodyGroups.get(go2.bodyIds.get('base')!)!.children as THREE.Mesh[];
      expectMaterialSpec(baseMeshes[0].material as THREE.MeshStandardMaterial, dark.frame);
      expectMaterialSpec(baseMeshes[3].material as THREE.MeshStandardMaterial, dark.shell);
      expect(baseMeshes[0].castShadow).toBe(true);
      expect(baseMeshes[0].receiveShadow).toBe(false);
      expect(baseMeshes[0].layers.isEnabled(STAGE_LAYER)).toBe(true);

      go2Scene.applyStudioTheme('light', null);
      expectMaterialSpec(baseMeshes[0].material as THREE.MeshStandardMaterial, light.frame);
      expectMaterialSpec(baseMeshes[3].material as THREE.MeshStandardMaterial, light.shell);
    } finally {
      go2Scene.dispose();
      disposeRobotModel(go2);
      removeVfsTree(go2.mujoco, `/working/test_${go2Entry.id}`);
    }

    // 2. Booster T1 (0.76 Trunk -> shell, 0.4 Waist -> frame)
    const t1Entry = entryById('booster_t1_29dof');
    const t1 = await loadRobotFromDisk(t1Entry);
    const t1Scene = buildRobotScene(t1, 'dark');
    try {
      const trunkMesh = t1Scene.bodyGroups.get(t1.bodyIds.get('Trunk')!)!.children[0] as THREE.Mesh;
      const waistMesh = t1Scene.bodyGroups.get(t1.bodyIds.get('Waist')!)!.children[0] as THREE.Mesh;
      expectMaterialSpec(trunkMesh.material as THREE.MeshStandardMaterial, dark.shell);
      expectMaterialSpec(waistMesh.material as THREE.MeshStandardMaterial, dark.frame);
    } finally {
      t1Scene.dispose();
      disposeRobotModel(t1);
      removeVfsTree(t1.mujoco, `/working/test_${t1Entry.id}`);
    }

    // 3. Stanford ToddlerBot (chromatic torso keeps original pastel tint with studio roughness/metalness)
    const toddyEntry = entryById('stanford_toddy');
    const toddy = await loadRobotFromDisk(toddyEntry);
    const toddyScene = buildRobotScene(toddy, 'dark');
    try {
      const torsoMesh = toddyScene.bodyGroups.get(toddy.bodyIds.get('torso')!)!.children[0] as THREE.Mesh;
      const mat = torsoMesh.material as THREE.MeshStandardMaterial;
      expectMaterialSpec(mat, dark.chromatic);
      expect(mat.color.getHexString()).not.toBe('e6e5e0');
      expect(mat.color.b).toBeGreaterThan(mat.color.r);
    } finally {
      toddyScene.dispose();
      disposeRobotModel(toddy);
      removeVfsTree(toddy.mujoco, `/working/test_${toddyEntry.id}`);
    }
  });

  it('deduplicates identical overlapping visual meshes on the same body and detects merged G1 URDFs', async () => {
    const MERGED_G1_XML = `<mujoco model="custom_g1_urdf">
  <asset>
    <mesh name="pelvis_contour_link" vertex="0 0 0  0.1 0 0  0 0.1 0  0 0 0.1" face="0 1 2  0 2 3"/>
  </asset>
  <worldbody>
    <body name="pelvis" pos="0 0 0.8">
      <freejoint name="pelvis"/>
      <geom type="mesh" mesh="pelvis_contour_link" contype="0" conaffinity="0" rgba="0.7 0.7 0.7 1"/>
      <geom type="mesh" mesh="pelvis_contour_link" contype="0" conaffinity="0" rgba="0.7 0.7 0.7 1"/>
    </body>
  </worldbody>
</mujoco>`;
    const robot = await loadRobotFromXmlString('__custom__', MERGED_G1_XML);
    const scene = buildRobotScene(robot, 'dark');
    try {
      expect(robot.bodyIds.has('pelvis_contour_link')).toBe(false);
      expect(isUnitreeG1Model(robot)).toBe(true);
      const pelvisMeshes = scene.bodyGroups.get(robot.bodyIds.get('pelvis')!)!.children;
      expect(pelvisMeshes).toHaveLength(1);
    } finally {
      scene.dispose();
      disposeRobotModel(robot);
      removeVfsTree(robot.mujoco, '/working/__custom__.xml');
    }
  });
});

describe('BVH skeleton studio theming', () => {
  const BVH = `HIERARCHY
ROOT Hips
{
  OFFSET 0 0 0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Yrotation Xrotation
  JOINT Chest
  {
    OFFSET 0 50 0
    CHANNELS 3 Zrotation Yrotation Xrotation
    End Site
    {
      OFFSET 0 10 0
    }
  }
}
MOTION
Frames: 1
Frame Time: 0.033333
0 0 0 0 0 0 0 0 0 0 0 0
`;

  it('applies frosted graphite matte Dark and Light studio materials across bone, joint, and selected spheres', () => {
    const texA = createFrostedGrainTexture(32);
    const texB = createFrostedGrainTexture(32);
    expect(texA.wrapS).toBe(THREE.RepeatWrapping);
    expect(texA.wrapT).toBe(THREE.RepeatWrapping);
    expect(texA.image.data).toEqual(texB.image.data);
    texA.dispose();
    texB.dispose();

    const anim = parseBvh(BVH);
    const sk = buildSkeletonView(anim, 0.01, 'dark');
    try {
      const hipsGroup = sk.root.children[0].children[0] as THREE.Group;
      const jointSphere = hipsGroup.children.find(
        (obj) => (obj as THREE.Mesh).geometry?.type === 'SphereGeometry',
      ) as THREE.Mesh;
      const boneCapsule = hipsGroup.children.find(
        (obj) => (obj as THREE.Mesh).geometry?.type === 'CapsuleGeometry',
      ) as THREE.Mesh;

      const darkBoneMat = boneCapsule.material as THREE.MeshStandardMaterial;
      const darkJointMat = jointSphere.material as THREE.MeshStandardMaterial;
      expectMaterialSpec(darkBoneMat, STUDIO_THEMES.dark.skeleton.bone);
      expectMaterialSpec(darkJointMat, STUDIO_THEMES.dark.skeleton.joint);
      expect(darkBoneMat.emissive.getHex()).toBe(0x000000);
      expect(darkBoneMat.roughness).toBeGreaterThanOrEqual(0.7);
      expect(darkBoneMat.envMapIntensity).toBeLessThanOrEqual(0.35);
      expect(darkBoneMat.bumpMap).toBeInstanceOf(THREE.DataTexture);
      expect(darkBoneMat.bumpScale).toBeCloseTo(STUDIO_THEMES.dark.skeleton.bone.bumpScale!, 6);

      sk.setSelected(0);
      expectMaterialSpec(
        jointSphere.material as THREE.MeshStandardMaterial,
        STUDIO_THEMES.dark.skeleton.selected,
      );

      const dummyEnv = new THREE.Texture();
      sk.applyTheme('light', dummyEnv);
      expectMaterialSpec(darkBoneMat, STUDIO_THEMES.light.skeleton.bone);
      expectMaterialSpec(
        jointSphere.material as THREE.MeshStandardMaterial,
        STUDIO_THEMES.light.skeleton.selected,
      );
      expect(darkBoneMat.bumpMap).toBeInstanceOf(THREE.DataTexture);
      expect(darkBoneMat.bumpScale).toBeCloseTo(STUDIO_THEMES.light.skeleton.bone.bumpScale!, 6);
      expect(darkBoneMat.envMap).toBe(dummyEnv);
      expect((jointSphere.material as THREE.MeshStandardMaterial).envMap).toBe(dummyEnv);

      sk.setSelected(null);
      expectMaterialSpec(
        jointSphere.material as THREE.MeshStandardMaterial,
        STUDIO_THEMES.light.skeleton.joint,
      );
      expect((jointSphere.material as THREE.MeshStandardMaterial).bumpMap).toBeInstanceOf(THREE.DataTexture);
      expect((jointSphere.material as THREE.MeshStandardMaterial).envMap).toBe(dummyEnv);
      dummyEnv.dispose();
    } finally {
      sk.dispose();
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
