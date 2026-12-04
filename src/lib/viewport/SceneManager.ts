/**
 * Shared three.js viewport: Z-up world (MuJoCo convention), checkerboard floor,
 * soft shadows, orbit controls, resize handling and a rAF render loop.
 *
 * The loop renders on demand: a frame is drawn only when something visible
 * changed — a tick callback returned `true` (playback advanced), the camera
 * moved (orbit, damping, follow-camera), objects were added to or removed from
 * the scene, the canvas resized, the theme switched, or a caller invoked
 * `invalidate()` after mutating the scene in place. An idle viewport therefore
 * costs no GPU time instead of redrawing shadows at 60 fps.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { appTheme, THEME_CHANGE_EVENT, type AppTheme } from '@/composables/useAppTheme';
import type { RobotSceneObject } from '@/lib/mujoco/threeScene';
import {
  OVERLAY_LAYER,
  STAGE_LAYER,
  STUDIO_LAYER,
  STUDIO_THEMES,
  applyStudioLights,
  createStudioEnvMap,
  createStudioLightRig,
  type StudioLightRig,
} from '@/lib/mujoco/studioVisuals';

export interface SceneManagerOptions {
  cameraPos?: [number, number, number];
  target?: [number, number, number];
  floor?: boolean;
}

/** Neutral greys tuned to the site palette (see src/plugins/vuetify.ts). */
const VIEWPORT_THEMES = {
  dark: {
    background: 0x1f1f1f,
    fogNear: 14,
    fogFar: 34,
    floor: ['#272727', '#313131'] as const,
  },
  light: {
    background: 0xeceae5,
    fogNear: 18,
    fogFar: 42,
    floor: ['#e8e8e4', '#dcdbd5'] as const,
  },
} as const;

export class SceneManager {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly controls: OrbitControls;
  private container: HTMLElement;
  private resizeObserver: ResizeObserver;
  private rafId = 0;
  private running = false;
  private clock = new THREE.Clock();
  private tickCallbacks = new Set<(dt: number) => boolean | void>();
  private needsRender = true;
  private shadersReady = false;
  private lastRenderAt = 0;
  private readonly renderedCamera = new THREE.Matrix4();
  private floorMesh: THREE.Mesh | null = null;
  private themeListener: ((event: Event) => void) | null = null;
  private currentTheme: AppTheme = appTheme.value;
  private bgColor = new THREE.Color(VIEWPORT_THEMES[appTheme.value].background);
  private studioRig: { lights: StudioLightRig; envTarget: THREE.WebGLRenderTarget } | null = null;
  private studioRobots = new Set<RobotSceneObject>();

  constructor(container: HTMLElement, options: SceneManagerOptions = {}) {
    this.container = container;

    this.scene = new THREE.Scene();
    this.scene.addEventListener('childadded', this.invalidate);
    this.scene.addEventListener('childremoved', this.onSceneChildRemoved);
    this.applyTheme(appTheme.value);

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.01, 120);
    this.camera.up.set(0, 0, 1); // Z-up
    const cp = options.cameraPos ?? [2.6, -2.6, 1.7];
    this.camera.position.set(cp[0], cp[1], cp[2]);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    const isMobile = window.matchMedia('(max-width: 959.98px)').matches;
    const dprCap = isMobile ? 1.5 : 2;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, dprCap));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);
    const canvas = this.renderer.domElement;
    canvas.style.display = 'block';
    // Keep the WebGL layer below HTML overlays on iOS WebKit (canvas can steal touches otherwise).
    canvas.style.position = 'absolute';
    canvas.style.inset = '0';
    canvas.style.zIndex = '0';

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    const t = options.target ?? [0, 0, 0.8];
    this.controls.target.set(t[0], t[1], t[2]);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI * 0.52;
    this.controls.minDistance = 0.4;
    this.controls.maxDistance = 30;
    // Fired while the user orbits and while damping settles.
    this.controls.addEventListener('change', this.invalidate);

    // Lights (Stage + Overlay; Layer 1 Studio robots use their own dedicated rig)
    const hemi = new THREE.HemisphereLight(0xdfeaff, 0x30363f, 1.0);
    hemi.position.set(0, 0, 1);
    hemi.layers.enable(OVERLAY_LAYER);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xffffff, 2.2);
    dir.position.set(3, -2.5, 5);
    dir.castShadow = true;
    dir.shadow.mapSize.set(isMobile ? 1024 : 2048, isMobile ? 1024 : 2048);
    dir.shadow.camera.left = -5;
    dir.shadow.camera.right = 5;
    dir.shadow.camera.top = 5;
    dir.shadow.camera.bottom = -5;
    dir.shadow.camera.near = 0.5;
    dir.shadow.camera.far = 20;
    dir.shadow.bias = -0.0002;
    dir.layers.enable(OVERLAY_LAYER);
    this.scene.add(dir);

    if (options.floor !== false) {
      this.floorMesh = makeCheckerFloor(appTheme.value);
      this.scene.add(this.floorMesh);
    }

    this.themeListener = (event: Event) => {
      const theme = (event as CustomEvent<{ theme: AppTheme }>).detail.theme;
      this.applyTheme(theme);
    };
    window.addEventListener(THEME_CHANGE_EVENT, this.themeListener);

    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(container);
    this.onResize();

    // Compiling the floor / shadow shaders is the bulk of the first frame.
    // Where the driver can link programs in the background
    // (KHR_parallel_shader_compile), compileAsync keeps that off the main
    // thread; the loop keeps ticking and draws once they are ready. Elsewhere
    // the first render compiles them as before (and three.js would only warn).
    if (this.renderer.extensions.has('KHR_parallel_shader_compile')) {
      this.renderer
        .compileAsync(this.scene, this.camera)
        .catch(() => undefined)
        .then(() => {
          this.shadersReady = true;
          this.invalidate();
        });
    } else {
      this.shadersReady = true;
    }
  }

  /**
   * Run `cb` every animation frame. Return `true` when it changed something
   * visible (e.g. posed the robot for a new frame) so this frame gets drawn.
   */
  onTick(cb: (dt: number) => boolean | void): () => void {
    this.tickCallbacks.add(cb);
    return () => this.tickCallbacks.delete(cb);
  }

  /** Draw the next frame: call after changing materials, visibility or poses in place. */
  invalidate = () => {
    this.needsRender = true;
  };

  private onSceneChildRemoved = (event: { child: THREE.Object3D }) => {
    for (const robot of this.studioRobots) {
      if (robot.root === event.child) {
        this.studioRobots.delete(robot);
        break;
      }
    }
    this.invalidate();
  };

  /** Add a MuJoCo robot scene and wire studio IBL/lighting when the robot uses it. */
  addRobotScene(robot: RobotSceneObject): void {
    this.scene.add(robot.root);
    if (robot.usesStudioLighting) {
      if (!this.studioRig) {
        const spec = STUDIO_THEMES[this.currentTheme];
        this.studioRig = {
          lights: createStudioLightRig(this.scene, spec.lights),
          envTarget: createStudioEnvMap(this.renderer, spec.ibl),
        };
      }
      this.studioRobots.add(robot);
      robot.applyStudioTheme(this.currentTheme, this.studioRig.envTarget.texture);
    }
    this.invalidate();
  }

  private renderFrame() {
    if (this.studioRobots.size === 0) {
      this.renderer.autoClear = true;
      this.renderer.shadowMap.autoUpdate = true;
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.scene.background = this.bgColor;
      this.camera.layers.set(STAGE_LAYER);
      this.camera.layers.enable(OVERLAY_LAYER);
      this.renderer.render(this.scene, this.camera);
      this.camera.layers.set(STAGE_LAYER);
      return;
    }

    const studioSpec = STUDIO_THEMES[this.currentTheme];

    // Pass 1: Stage (floor, background, fog, BVH skeleton) + G1 shadow caster on Layer 0.
    this.renderer.autoClear = true;
    this.renderer.shadowMap.autoUpdate = true;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.scene.background = this.bgColor;
    this.camera.layers.set(STAGE_LAYER);
    for (const robot of this.studioRobots) robot.setShadowOnlyMode(true);
    this.renderer.render(this.scene, this.camera);

    // Pass 2: G1 meshes on Layer 1 with Sim2Sim studio lights, PMREM softbox IBL, and ACESFilmic.
    this.renderer.autoClear = false;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = studioSpec.toneMappingExposure;
    this.scene.background = null;
    this.camera.layers.set(STUDIO_LAYER);
    for (const robot of this.studioRobots) robot.setShadowOnlyMode(false);
    this.renderer.render(this.scene, this.camera);

    // Pass 3: Transparent/overlay helpers on Layer 2 composited over combined depth buffer.
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.camera.layers.set(OVERLAY_LAYER);
    this.renderer.render(this.scene, this.camera);

    // Restore defaults.
    this.renderer.autoClear = true;
    this.renderer.shadowMap.autoUpdate = true;
    this.scene.background = this.bgColor;
    this.camera.layers.set(STAGE_LAYER);
  }

  setDampingEnabled(enabled: boolean) {
    this.controls.enableDamping = enabled;
  }

  /** Reposition the camera and orbit target (e.g. to frame a small robot). */
  setView(cameraPos: [number, number, number], target: [number, number, number]) {
    this.camera.position.set(cameraPos[0], cameraPos[1], cameraPos[2]);
    this.controls.target.set(target[0], target[1], target[2]);
    this.controls.update();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.clock.start();
    this.needsRender = true;
    const loop = () => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(loop);
      const dt = Math.min(this.clock.getDelta(), 0.1);
      for (const cb of this.tickCallbacks) if (cb(dt)) this.needsRender = true;
      this.controls.update();
      // Follow-camera code moves the camera directly, without a controls event.
      this.camera.updateMatrixWorld();
      if (cameraMoved(this.camera.matrixWorld, this.renderedCamera)) this.needsRender = true;
      const now = performance.now();
      // The slow heartbeat is only a safety net for an in-place change nobody
      // reported; every known mutation path invalidates explicitly.
      if (!this.shadersReady) return;
      if (!this.needsRender && now - this.lastRenderAt < IDLE_REDRAW_MS) return;
      this.renderFrame();
      this.renderedCamera.copy(this.camera.matrixWorld);
      this.lastRenderAt = now;
      this.needsRender = false;
    };
    loop();
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.rafId);
  }

  /** Re-run layout after container size changes (e.g. drawer open/close). */
  resize() {
    this.onResize();
  }

  private onResize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h); // clears the canvas
    this.invalidate();
  }

  dispose() {
    this.stop();
    if (this.themeListener) {
      window.removeEventListener(THEME_CHANGE_EVENT, this.themeListener);
      this.themeListener = null;
    }
    this.scene.removeEventListener('childadded', this.invalidate);
    this.scene.removeEventListener('childremoved', this.onSceneChildRemoved);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.studioRig?.envTarget.dispose();
    this.studioRig = null;
    this.studioRobots.clear();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    });
  }

  applyTheme(theme: AppTheme) {
    this.currentTheme = theme;
    const palette = VIEWPORT_THEMES[theme];
    this.bgColor = new THREE.Color(palette.background);
    this.scene.background = this.bgColor;
    this.scene.fog = new THREE.Fog(palette.background, palette.fogNear, palette.fogFar);
    this.invalidate();

    if (this.floorMesh) {
      const floorMat = this.floorMesh.material as THREE.MeshStandardMaterial;
      const oldMap = floorMat.map;
      floorMat.map = makeCheckerTexture(theme);
      floorMat.needsUpdate = true;
      oldMap?.dispose();
    }

    if (this.studioRig) {
      const spec = STUDIO_THEMES[theme];
      const oldEnv = this.studioRig.envTarget;
      this.studioRig.envTarget = createStudioEnvMap(this.renderer, spec.ibl);
      oldEnv.dispose();
      applyStudioLights(this.studioRig.lights, spec.lights);
      for (const robot of this.studioRobots) {
        robot.applyStudioTheme(theme, this.studioRig.envTarget.texture);
      }
    }
  }
}

const IDLE_REDRAW_MS = 1000;

/** Camera moved since the last drawn frame (tolerant of follow-camera float creep). */
function cameraMoved(current: THREE.Matrix4, rendered: THREE.Matrix4): boolean {
  const a = current.elements;
  const b = rendered.elements;
  for (let i = 0; i < 16; i++) if (Math.abs(a[i] - b[i]) > 1e-6) return true;
  return false;
}

function makeCheckerTexture(theme: AppTheme): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const [c0, c1] = VIEWPORT_THEMES[theme].floor;
  const n = 8;
  const cell = size / n;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      ctx.fillStyle = (i + j) % 2 === 0 ? c0 : c1;
      ctx.fillRect(i * cell, j * cell, cell, cell);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  const repeats = 14;
  texture.repeat.set(repeats, repeats);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function makeCheckerFloor(theme: AppTheme): THREE.Mesh {
  const texture = makeCheckerTexture(theme);
  const repeats = 14;

  const geo = new THREE.PlaneGeometry(repeats * 2, repeats * 2);
  const mat = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.92,
    metalness: 0.0,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'floor';
  return mesh; // PlaneGeometry lies in XY; with Z-up world it is already the ground
}
