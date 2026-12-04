/**
 * Distance-faded planar reflector floor (Z-up / Three.js r177), ported from
 * `ImChong/Robot_Learning_Sim2Sim_Online` (`src/simulation/utils/Reflector.js`).
 *
 * Renders a mirrored pass of `STAGE_LAYER` into an offscreen linear HDR target
 * under `NoToneMapping`, then mixes the reflection before `#include <tonemapping_fragment>`
 * with smooth radial attenuation around the tracked character anchor `(uAnchorXY)`.
 */

import * as THREE from 'three';

export interface ReflectorOptions {
  textureWidth?: number;
  textureHeight?: number;
  clipBias?: number;
  multisample?: number;
  useHalfFloat?: boolean;
  texture?: THREE.Texture;
  reflectivity?: number;
  fadeNear?: number;
  fadeFar?: number;
  roughness?: number;
  metalness?: number;
  envMapIntensity?: number;
  fog?: boolean;
}

export interface FloorAppearanceOptions {
  texture?: THREE.Texture;
  envMap?: THREE.Texture | null;
  roughness?: number;
  metalness?: number;
  reflectivity?: number;
  envMapIntensity?: number;
  fog?: boolean;
  fadeNear?: number;
  fadeFar?: number;
}

interface ReflectorUniforms {
  tDiffuse: { value: THREE.Texture };
  textureMatrix: { value: THREE.Matrix4 };
  uReflectivity: { value: number };
  uFadeNear: { value: number };
  uFadeFar: { value: number };
  uAnchorXY: { value: THREE.Vector2 };
}

export class Reflector extends THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial> {
  override readonly type = 'Reflector';
  readonly isReflector = true;
  readonly virtualCamera = new THREE.PerspectiveCamera();

  private readonly reflectorUniforms: ReflectorUniforms;
  private readonly useHalfFloat: boolean;
  private textureSize: number;
  private multisample: number;
  private targetType: THREE.TextureDataType;
  private renderTarget: THREE.WebGLRenderTarget;
  private compiledUniforms: Record<string, THREE.IUniform> | null = null;
  private isRendering = false;

  constructor(geometry: THREE.BufferGeometry, options: ReflectorOptions = {}) {
    const textureWidth = options.textureWidth ?? 512;
    const textureHeight = options.textureHeight ?? 512;
    const clipBias = options.clipBias ?? 0.003;
    const multisample = options.multisample ?? 0;
    const useHalfFloat = options.useHalfFloat ?? true;
    const reflectivity = options.reflectivity ?? 0.13;
    const fadeNear = options.fadeNear ?? 1.0;
    const fadeFar = options.fadeFar ?? 12.0;
    const roughness = options.roughness ?? 0.78;
    const metalness = options.metalness ?? 0.0;
    const envMapIntensity = options.envMapIntensity ?? 0.08;
    const fogEnabled = options.fog ?? true;

    const initialType: THREE.TextureDataType = useHalfFloat
      ? THREE.HalfFloatType
      : THREE.UnsignedByteType;
    const renderTarget = new THREE.WebGLRenderTarget(textureWidth, textureHeight, {
      ...(multisample > 0 ? { samples: multisample } : {}),
      type: initialType,
    });

    const textureMatrix = new THREE.Matrix4();
    const sharedUniforms: ReflectorUniforms = {
      tDiffuse: { value: renderTarget.texture },
      textureMatrix: { value: textureMatrix },
      uReflectivity: { value: reflectivity },
      uFadeNear: { value: fadeNear },
      uFadeFar: { value: fadeFar },
      uAnchorXY: { value: new THREE.Vector2(0, 0) },
    };

    const material = new THREE.MeshPhysicalMaterial({
      map: options.texture ?? null,
      roughness,
      metalness,
      envMapIntensity,
      fog: fogEnabled,
      depthWrite: false,
    });

    super(geometry, material);

    this.castShadow = false;
    this.receiveShadow = true;

    this.useHalfFloat = useHalfFloat;
    this.textureSize = textureWidth;
    this.multisample = multisample;
    this.targetType = initialType;
    this.renderTarget = renderTarget;
    this.reflectorUniforms = sharedUniforms;

    material.customProgramCacheKey = () => 'rro-reflector-v1';
    material.onBeforeCompile = (shader) => {
      let bodyStart = shader.vertexShader.indexOf('void main() {');
      shader.vertexShader =
        shader.vertexShader.slice(0, bodyStart) +
        '\nuniform mat4 textureMatrix;\nvarying vec4 vUv3;\nvarying vec3 vFloorWorldPos;\n' +
        shader.vertexShader.slice(bodyStart).replace(
          /}\s*$/,
          '\n\tvUv3 = textureMatrix * vec4( position, 1.0 );\n\tvFloorWorldPos = ( modelMatrix * vec4( position, 1.0 ) ).xyz;\n}',
        );

      bodyStart = shader.fragmentShader.indexOf('void main() {');
      const prefix =
        '\nuniform sampler2D tDiffuse;\nuniform float uReflectivity;\nuniform float uFadeNear;\nuniform float uFadeFar;\nuniform vec2 uAnchorXY;\nvarying vec4 vUv3;\nvarying vec3 vFloorWorldPos;\n';
      const mainBody = shader.fragmentShader.slice(bodyStart).replace(
        '#include <tonemapping_fragment>',
        `vec4 reflSample = texture2DProj( tDiffuse, vUv3 );
        float distXY = length( vFloorWorldPos.xy - uAnchorXY );
        float reflFade = smoothstep( uFadeFar, uFadeNear, distXY );
        float reflMask = clamp( uReflectivity * reflFade, 0.0, 0.5 );
        gl_FragColor.rgb = mix( gl_FragColor.rgb, reflSample.rgb, reflMask );
        #include <tonemapping_fragment>`,
      );
      shader.fragmentShader = shader.fragmentShader.slice(0, bodyStart) + prefix + mainBody;

      shader.uniforms.tDiffuse = sharedUniforms.tDiffuse;
      shader.uniforms.textureMatrix = sharedUniforms.textureMatrix;
      shader.uniforms.uReflectivity = sharedUniforms.uReflectivity;
      shader.uniforms.uFadeNear = sharedUniforms.uFadeNear;
      shader.uniforms.uFadeFar = sharedUniforms.uFadeFar;
      shader.uniforms.uAnchorXY = sharedUniforms.uAnchorXY;
      this.compiledUniforms = shader.uniforms;
    };

    // Scratch state for oblique reflection camera calculation (allocated once).
    const reflectorPlane = new THREE.Plane();
    const normal = new THREE.Vector3();
    const reflectorWorldPosition = new THREE.Vector3();
    const cameraWorldPosition = new THREE.Vector3();
    const rotationMatrix = new THREE.Matrix4();
    const lookAtPosition = new THREE.Vector3(0, 0, -1);
    const clipPlane = new THREE.Vector4();
    const view = new THREE.Vector3();
    const target = new THREE.Vector3();
    const q = new THREE.Vector4();
    const viewport = new THREE.Vector4();
    const virtualCamera = this.virtualCamera;

    this.onBeforeRender = (renderer, scene, camera) => {
      if (this.isRendering) return;
      this.isRendering = true;

      try {
        this.ensureCompatibleRenderTarget(renderer);

        reflectorWorldPosition.setFromMatrixPosition(this.matrixWorld);
        cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld);

        rotationMatrix.extractRotation(this.matrixWorld);
        normal.set(0, 0, 1).applyMatrix4(rotationMatrix);

        view.subVectors(reflectorWorldPosition, cameraWorldPosition);
        // Skip reflection when camera looks from below the floor plane.
        if (view.dot(normal) > 0) return;

        view.reflect(normal).negate().add(reflectorWorldPosition);

        rotationMatrix.extractRotation(camera.matrixWorld);
        lookAtPosition.set(0, 0, -1).applyMatrix4(rotationMatrix).add(cameraWorldPosition);

        target.subVectors(reflectorWorldPosition, lookAtPosition);
        target.reflect(normal).negate().add(reflectorWorldPosition);

        virtualCamera.position.copy(view);
        virtualCamera.up.set(0, 1, 0).applyMatrix4(rotationMatrix).reflect(normal);
        virtualCamera.lookAt(target);
        if ('far' in camera && typeof camera.far === 'number') {
          virtualCamera.far = camera.far;
        }
        virtualCamera.layers.mask = camera.layers.mask;
        virtualCamera.updateMatrixWorld();
        virtualCamera.projectionMatrix.copy(camera.projectionMatrix);

        textureMatrix.set(
          0.5, 0.0, 0.0, 0.5,
          0.0, 0.5, 0.0, 0.5,
          0.0, 0.0, 0.5, 0.5,
          0.0, 0.0, 0.0, 1.0,
        );
        textureMatrix.multiply(virtualCamera.projectionMatrix);
        textureMatrix.multiply(virtualCamera.matrixWorldInverse);
        textureMatrix.multiply(this.matrixWorld);

        // Oblique near-plane clipping (Lengyel 2007) so below-floor geometry is clipped cleanly.
        reflectorPlane.setFromNormalAndCoplanarPoint(normal, reflectorWorldPosition);
        reflectorPlane.applyMatrix4(virtualCamera.matrixWorldInverse);
        clipPlane.set(
          reflectorPlane.normal.x,
          reflectorPlane.normal.y,
          reflectorPlane.normal.z,
          reflectorPlane.constant,
        );

        const projectionMatrix = virtualCamera.projectionMatrix;
        q.x = (Math.sign(clipPlane.x) + projectionMatrix.elements[8]) / projectionMatrix.elements[0];
        q.y = (Math.sign(clipPlane.y) + projectionMatrix.elements[9]) / projectionMatrix.elements[5];
        q.z = -1.0;
        q.w = (1.0 + projectionMatrix.elements[10]) / projectionMatrix.elements[14];

        clipPlane.multiplyScalar(2.0 / clipPlane.dot(q));
        projectionMatrix.elements[2] = clipPlane.x;
        projectionMatrix.elements[6] = clipPlane.y;
        projectionMatrix.elements[10] = clipPlane.z + 1.0 - clipBias;
        projectionMatrix.elements[14] = clipPlane.w;

        this.visible = false;

        const currentRenderTarget = renderer.getRenderTarget();
        const currentXrEnabled = renderer.xr.enabled;
        const currentShadowAutoUpdate = renderer.shadowMap.autoUpdate;
        const currentToneMapping = renderer.toneMapping;
        const currentAutoClear = renderer.autoClear;
        renderer.getViewport(viewport);

        renderer.xr.enabled = false;
        renderer.shadowMap.autoUpdate = false;
        renderer.toneMapping = THREE.NoToneMapping;
        renderer.autoClear = true;

        renderer.setRenderTarget(this.renderTarget);
        renderer.state.buffers.depth.setMask(true);
        renderer.render(scene, virtualCamera);

        renderer.xr.enabled = currentXrEnabled;
        renderer.shadowMap.autoUpdate = currentShadowAutoUpdate;
        renderer.toneMapping = currentToneMapping;
        renderer.autoClear = currentAutoClear;
        renderer.setRenderTarget(currentRenderTarget);
        renderer.setViewport(viewport);

        this.visible = true;
      } finally {
        this.isRendering = false;
      }
    };
  }

  private ensureCompatibleRenderTarget(renderer: THREE.WebGLRenderer): void {
    const supportsHalfFloat =
      this.useHalfFloat &&
      renderer.capabilities.isWebGL2 &&
      (renderer.extensions.has('EXT_color_buffer_half_float') ||
        renderer.extensions.has('EXT_color_buffer_float'));
    const desiredType: THREE.TextureDataType = supportsHalfFloat
      ? THREE.HalfFloatType
      : THREE.UnsignedByteType;
    const desiredSamples = renderer.capabilities.isWebGL2 ? this.multisample : 0;

    if (desiredType === this.targetType && desiredSamples === this.multisample) return;

    this.multisample = desiredSamples;
    this.targetType = desiredType;
    this.rebuildRenderTarget();
  }

  private rebuildRenderTarget(): void {
    this.renderTarget.dispose();
    this.renderTarget = new THREE.WebGLRenderTarget(this.textureSize, this.textureSize, {
      ...(this.multisample > 0 ? { samples: this.multisample } : {}),
      type: this.targetType,
    });
    this.reflectorUniforms.tDiffuse.value = this.renderTarget.texture;
    if (this.compiledUniforms?.tDiffuse) {
      this.compiledUniforms.tDiffuse.value = this.renderTarget.texture;
    }
  }

  getRenderTarget(): THREE.WebGLRenderTarget {
    return this.renderTarget;
  }

  setReflectivity(value: number): void {
    this.reflectorUniforms.uReflectivity.value = Number.isFinite(value) ? value : 0.13;
  }

  setFadeRange(nearDist?: number, farDist?: number): void {
    if (nearDist !== undefined && Number.isFinite(nearDist)) {
      this.reflectorUniforms.uFadeNear.value = nearDist;
    }
    if (farDist !== undefined && Number.isFinite(farDist)) {
      this.reflectorUniforms.uFadeFar.value = farDist;
    }
  }

  setAnchorXY(x: number, y: number): void {
    this.reflectorUniforms.uAnchorXY.value.set(
      Number.isFinite(x) ? x : 0,
      Number.isFinite(y) ? y : 0,
    );
  }

  setFloorAppearance(options: FloorAppearanceOptions = {}): void {
    if (options.texture !== undefined) {
      this.material.map = options.texture;
    }
    if (options.envMap !== undefined) {
      this.material.envMap = options.envMap;
    }
    if (options.roughness !== undefined && Number.isFinite(options.roughness)) {
      this.material.roughness = options.roughness;
    }
    if (options.metalness !== undefined && Number.isFinite(options.metalness)) {
      this.material.metalness = options.metalness;
    }
    if (options.envMapIntensity !== undefined && Number.isFinite(options.envMapIntensity)) {
      this.material.envMapIntensity = options.envMapIntensity;
    }
    if (typeof options.fog === 'boolean') {
      this.material.fog = options.fog;
    }
    if (options.reflectivity !== undefined && Number.isFinite(options.reflectivity)) {
      this.setReflectivity(options.reflectivity);
    }
    this.setFadeRange(options.fadeNear, options.fadeFar);
    this.material.color.setRGB(1, 1, 1);
    this.material.needsUpdate = true;
  }

  setReflectionQuality(textureSize: number, multisample?: number): void {
    const size = Math.max(64, Math.min(1024, Math.round(textureSize)));
    const samples = multisample ?? this.multisample;
    if (size === this.textureSize && samples === this.multisample) return;
    this.textureSize = size;
    this.multisample = samples;
    this.rebuildRenderTarget();
  }

  dispose(): void {
    this.renderTarget.dispose();
    this.material.dispose();
  }
}
