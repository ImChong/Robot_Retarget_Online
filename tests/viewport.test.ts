import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { parseBvh } from '../src/lib/bvh/parse';
import { buildSkeletonView } from '../src/lib/viewport/skeletonView';
import { blendQpos } from '../src/lib/viewport/poseBlend';
import {
  followOrbitCamera,
  horizontalYaw,
  jointIndexByName,
  VIEWPORT_ANCHOR,
} from '../src/lib/viewport/sceneAlignment';
import { attachViewportTouchGuard, type SceneManager } from '../src/lib/viewport/SceneManager';

const MINI_BVH = `HIERARCHY
ROOT Hips
{
  OFFSET 0 90 0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Yrotation Xrotation
  JOINT Chest
  {
    OFFSET 0 40 0
    CHANNELS 3 Zrotation Yrotation Xrotation
    End Site
    {
      OFFSET 0 20 0
    }
  }
}
MOTION
Frames: 2
Frame Time: 0.033333
0 0 0 0 0 0 0 0 0 0 0 0
10 5 0 0 0 0 0 0 0 0 0 0
`;

describe('skeleton hip lock', () => {
  it('keeps Hips at a fixed world anchor across frames', () => {
    const anim = parseBvh(MINI_BVH);
    const sk = buildSkeletonView(anim, 0.01);
    const hips = jointIndexByName(anim, 'Hips');
    const anchor = VIEWPORT_ANCHOR.clone();
    const out = new THREE.Vector3();

    for (const frame of [0, 1]) {
      sk.setFrame(frame);
      sk.lockJointToWorld(hips, anchor);
      sk.getJointWorldPos(hips, out);
      expect(out.x).toBeCloseTo(anchor.x, 4);
      expect(out.y).toBeCloseTo(anchor.y, 4);
      expect(out.z).toBeCloseTo(anchor.z, 4);
    }
  });
});

describe('setFrameBlend', () => {
  it('interpolates hip position halfway between frames', () => {
    const anim = parseBvh(MINI_BVH);
    const sk = buildSkeletonView(anim, 0.01);
    const hips = jointIndexByName(anim, 'Hips');
    const p0 = new THREE.Vector3();
    const p1 = new THREE.Vector3();
    const mid = new THREE.Vector3();

    sk.setFrame(0);
    sk.getJointWorldPos(hips, p0);
    sk.setFrame(1);
    sk.getJointWorldPos(hips, p1);
    sk.setFrameBlend(0.5);
    sk.getJointWorldPos(hips, mid);

    expect(mid.x).toBeCloseTo((p0.x + p1.x) / 2, 4);
    expect(mid.y).toBeCloseTo((p0.y + p1.y) / 2, 4);
    expect(mid.z).toBeCloseTo((p0.z + p1.z) / 2, 4);
  });
});

describe('setFrame', () => {
  it('floors fractional frame indices instead of reading invalid pose data', () => {
    const anim = parseBvh(MINI_BVH);
    const sk = buildSkeletonView(anim, 0.01);
    const hips = jointIndexByName(anim, 'Hips');
    const at0 = new THREE.Vector3();
    const atHalf = new THREE.Vector3();

    sk.setFrame(0);
    sk.getJointWorldPos(hips, at0);
    sk.setFrame(0.9);
    sk.getJointWorldPos(hips, atHalf);

    expect(atHalf.x).toBeCloseTo(at0.x, 4);
    expect(atHalf.y).toBeCloseTo(at0.y, 4);
    expect(atHalf.z).toBeCloseTo(at0.z, 4);
  });
});

describe('blendQpos', () => {
  it('lerps root translation and slerps quaternion', () => {
    const nq = 8;
    const qpos = new Float64Array([
      0, 0, 0, 1, 0, 0, 0, 0,
      2, 0, 0, 1, 0, 0, 0, 0,
    ]);
    const out = new Float64Array(nq);
    blendQpos(out, qpos, nq, 2, 0.5);
    expect(out[0]).toBeCloseTo(1, 5);
    expect(out[3]).toBeCloseTo(1, 5);
  });
});

describe('followOrbitCamera', () => {
  it('moves camera and target toward the tracked point', () => {
    const target = new THREE.Vector3(0, 0, 0);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(2, -2, 1);
    const sm = {
      controls: { target },
      camera,
    } as Pick<SceneManager, 'controls' | 'camera'> as SceneManager;

    followOrbitCamera(sm, new THREE.Vector3(1, 0.5, 0.9), 1);

    expect(target.x).toBeCloseTo(1, 5);
    expect(target.y).toBeCloseTo(0.5, 5);
    expect(target.z).toBeCloseTo(0.9, 5);
    expect(camera.position.x).toBeCloseTo(3, 5);
    expect(camera.position.y).toBeCloseTo(-1.5, 5);
    expect(camera.position.z).toBeCloseTo(1.9, 5);
  });
});

describe('horizontalYaw', () => {
  it('returns 0 for identity facing +Y', () => {
    expect(horizontalYaw(new THREE.Quaternion())).toBeCloseTo(0, 5);
  });

  it('returns ±π/2 for facing ±X', () => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
    expect(Math.abs(horizontalYaw(q))).toBeCloseTo(Math.PI / 2, 4);
  });
});

describe('attachViewportTouchGuard', () => {
  function fakeElement() {
    const props = new Map<string, string>();
    const style = new Proxy(
      {
        touchAction: '',
        overscrollBehavior: '',
        userSelect: '',
        setProperty: (name: string, value: string) => {
          props.set(name, value);
        },
        getPropertyValue: (name: string) => props.get(name) ?? '',
      },
      {
        set(target, key, value) {
          Reflect.set(target, key, value);
          return true;
        },
      },
    );
    const listeners = new Map<string, Array<{ fn: (e: unknown) => void; options?: AddEventListenerOptions }>>();
    return {
      style,
      addEventListener(type: string, fn: (e: unknown) => void, options?: AddEventListenerOptions) {
        const list = listeners.get(type) ?? [];
        list.push({ fn, options });
        listeners.set(type, list);
      },
      removeEventListener(type: string, fn: (e: unknown) => void) {
        const list = listeners.get(type);
        if (!list) return;
        listeners.set(
          type,
          list.filter((entry) => entry.fn !== fn),
        );
      },
      listeners,
      dispatch(type: string, event: unknown) {
        for (const entry of listeners.get(type) ?? []) {
          entry.fn(event);
        }
      },
    };
  }

  it('locks touch-action, overscroll-behavior, and selection on container and canvas', () => {
    const container = fakeElement();
    const canvas = fakeElement();

    const detach = attachViewportTouchGuard(
      container as unknown as HTMLElement,
      canvas as unknown as HTMLElement,
    );

    for (const el of [container, canvas]) {
      expect(el.style.touchAction).toBe('none');
      expect(el.style.overscrollBehavior).toBe('none');
      expect(el.style.getPropertyValue('-webkit-user-select')).toBe('none');
      expect(el.style.userSelect).toBe('none');
    }

    const touchmoveListeners = canvas.listeners.get('touchmove') ?? [];
    expect(touchmoveListeners).toHaveLength(1);
    expect(touchmoveListeners[0].options).toEqual({ passive: false });

    let prevented = 0;
    canvas.dispatch('touchmove', { cancelable: true, preventDefault: () => { prevented += 1; } });
    expect(prevented).toBe(1);

    canvas.dispatch('touchmove', { cancelable: false, preventDefault: () => { prevented += 1; } });
    expect(prevented).toBe(1);

    detach();
    expect(canvas.listeners.get('touchmove') ?? []).toHaveLength(0);
    canvas.dispatch('touchmove', { cancelable: true, preventDefault: () => { prevented += 1; } });
    expect(prevented).toBe(1);
  });
});
