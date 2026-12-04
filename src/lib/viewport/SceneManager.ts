/**
 * Shared three.js viewport: Z-up world (MuJoCo convention), dot-matrix
 * Reflector floor, seamless SkyDome + FogExp2 horizon, soft shadows,
 * orbit controls, resize handling, and an on-demand rAF render loop.
 *
 * The loop renders on demand: a frame is drawn only when something visible
 * changed — a tick callback returned `true` (playback advanced), the camera
 * moved (orbit, damping, follow-camera), objects were added to or removed from
 * the scene, the anchor moved, the canvas resized, the theme switched, or a
 * caller invoked `invalidate()` after mutating the scene in place.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { appTheme, THEME_CHANGE_EVENT, type AppTheme } from '@/composables/useAppTheme';
import type { RobotSceneObject } from '@/lib/mujoco/threeScene';
import type { SkeletonView } from '@/lib/viewport/skeletonView';
import {
  OVERLAY_LAYER,
  STAGE_LAYER,
  STUDIO_THEMES,
  StudioVisualRig,
} from '@/lib/mujoco/studioVisuals';

export interface SceneManagerOptions {
  cameraPos?: [number, number, number];
  target?: [number, number, number];
  floor?: boolean;
}

/**
 * Lock touch gestures on a WebGL viewport and its canvas so single-finger orbit
 * and two-finger pinch never fall back to WebKit page scrolling or rubber-banding.
 */
export function attachViewportTouchGuard(
  container: HTMLElement,
  canvas: HTMLElement,
): () => void {
  for (const el of [container, canvas]) {
    el.style.touchAction = 'none';
    el.style.overscrollBehavior = 'none';
    el.style.setProperty('-webkit-user-select', 'none');
    el.style.userSelect = 'none';
  }
  const onTouchMove = (e: TouchEvent) => {
    if (e.cancelable) e.preventDefault();
  };
  canvas.addEventListener('touchmove', onTouchMove, { passive: false });
  return () => {
    canvas.removeEventListener('touchmove', onTouchMove);
  };
}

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
  private themeCallbacks = new Set<(theme: AppTheme) => void>();
  private needsRender = true;
  private shadersReady = false;
  private lastRenderAt = 0;
  private readonly renderedCamera = new THREE.Matrix4();
  private themeListener: ((event: Event) => void) | null = null;
  private currentTheme: AppTheme = appTheme.value;
  private studioRig: StudioVisualRig;
  private robots = new Set<RobotSceneObject>();
  private skeletons = new Set<SkeletonView>();
  private anchorX = 0;
  private anchorY = 0;
  private detachTouchGuard: () => void;

  constructor(container: HTMLElement, options: SceneManagerOptions = {}) {
    this.container = container;

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.01, 280);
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
    this.detachTouchGuard = attachViewportTouchGuard(container, canvas);
    const t = options.target ?? [0, 0, 0.8];
    this.controls.target.set(t[0], t[1], t[2]);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI * 0.52;
    this.controls.minDistance = 0.4;
    this.controls.maxDistance = 30;
    // Fired while the user orbits and while damping settles.
    this.controls.addEventListener('change', this.invalidate);

    this.studioRig = new StudioVisualRig(this.scene, this.renderer, this.camera, {
      floor: options.floor !== false,
      isMobile,
    });
    this.applyTheme(appTheme.value);

    this.scene.addEventListener('childadded', this.invalidate);
    this.scene.addEventListener('childremoved', this.onSceneChildRemoved);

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

  getTheme(): AppTheme {
    return this.currentTheme;
  }

  onThemeChange(cb: (theme: AppTheme) => void): () => void {
    this.themeCallbacks.add(cb);
    return () => this.themeCallbacks.delete(cb);
  }

  /** Draw the next frame: call after changing materials, visibility or poses in place. */
  invalidate = () => {
    this.needsRender = true;
  };

  private onSceneChildRemoved = (event: { child: THREE.Object3D }) => {
    for (const robot of this.robots) {
      if (robot.root === event.child) {
        this.robots.delete(robot);
        break;
      }
    }
    for (const sk of this.skeletons) {
      if (sk.root === event.child) {
        this.skeletons.delete(sk);
        break;
      }
    }
    this.invalidate();
  };

  /** Add a MuJoCo robot scene and sync its studio PBR materials to the current theme. */
  addRobotScene(robot: RobotSceneObject): void {
    this.scene.add(robot.root);
    this.robots.add(robot);
    robot.applyStudioTheme(this.currentTheme, this.studioRig.envTexture);
    this.invalidate();
  }

  /** Add a BVH skeleton view and sync its studio PBR materials to the current theme. */
  addSkeletonView(skeleton: SkeletonView): void {
    this.scene.add(skeleton.root);
    this.skeletons.add(skeleton);
    skeleton.applyTheme(this.currentTheme, this.studioRig.envTexture);
    this.invalidate();
  }

  /**
   * Keep the SkyDome, shadow frustum, spotlight, and 2m-snapped reflector
   * floor centered under the active character without invalidating idle frames.
   */
  setAnchor(x: number, y: number): void {
    const ax = Number.isFinite(x) ? x : 0;
    const ay = Number.isFinite(y) ? y : 0;
    if (Math.hypot(ax - this.anchorX, ay - this.anchorY) < 1e-5) return;
    this.anchorX = ax;
    this.anchorY = ay;
    this.studioRig.updateAnchor(ax, ay);
    this.invalidate();
  }

  private renderFrame() {
    const studioSpec = STUDIO_THEMES[this.currentTheme];

    // Pass 1: Stage (SkyDome, dot-matrix Reflector floor, spotlight, robots, BVH skeleton)
    // with studio PMREM softbox IBL, 3-point lighting, and ACESFilmicToneMapping.
    this.renderer.autoClear = true;
    this.renderer.shadowMap.autoUpdate = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = studioSpec.toneMappingExposure;
    this.scene.background = this.studioRig.backgroundColor;
    this.camera.layers.set(STAGE_LAYER);
    this.renderer.render(this.scene, this.camera);

    // Pass 2: Overlay helpers (correspondence lines, markers, gizmo handles, keypoint cloud).
    this.renderer.autoClear = false;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.scene.background = null;
    this.camera.layers.set(OVERLAY_LAYER);
    this.renderer.render(this.scene, this.camera);

    // Restore defaults.
    this.renderer.autoClear = true;
    this.renderer.shadowMap.autoUpdate = true;
    this.scene.background = this.studioRig.backgroundColor;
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
    this.themeCallbacks.clear();
    this.scene.removeEventListener('childadded', this.invalidate);
    this.scene.removeEventListener('childremoved', this.onSceneChildRemoved);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.detachTouchGuard();
    this.robots.clear();
    this.skeletons.clear();
    this.studioRig.dispose();
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  applyTheme(theme: AppTheme) {
    this.currentTheme = theme;
    this.studioRig.applyTheme(theme);
    for (const robot of this.robots) {
      robot.applyStudioTheme(theme, this.studioRig.envTexture);
    }
    for (const sk of this.skeletons) {
      sk.applyTheme(theme, this.studioRig.envTexture);
    }
    for (const cb of this.themeCallbacks) cb(theme);
    this.invalidate();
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
