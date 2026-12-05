import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  HalfFloatType,
  Matrix4,
  Mesh,
  Points,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderTarget,
} from 'three';
import { MeshSurfaceSampler } from 'three/examples/jsm/math/MeshSurfaceSampler.js';
import particlesVert from './shaders/particles.vert.glsl?raw';
import particlesFrag from './shaders/particles.frag.glsl?raw';
import dustVert from './shaders/dust.vert.glsl?raw';
import dustFrag from './shaders/dust.frag.glsl?raw';
import nebulaVert from './shaders/nebula.vert.glsl?raw';
import nebulaFrag from './shaders/nebula.frag.glsl?raw';
import { NOISE_GLSL } from './shaders/noise.js';
import { mulberry32 } from './utils.js';

function meshArea(geometry) {
  const pos = geometry.attributes.position;
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  let area = 0;
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    area += b.sub(a).cross(c.sub(a)).length() * 0.5;
  }
  return area;
}

/**
 * Particles sampled on the surface of every letter (area weighted, so the density
 * is even). They store their position in the letter's local space and are
 * transformed by the letter's world matrix in the vertex shader, so the aura
 * follows every move of the letters for free.
 */
export function createLetterParticles(letters, count, shared) {
  const rand = mulberry32(20261204);
  const areas = letters.map((l) => meshArea(l.geometry));
  const total = areas.reduce((s, a) => s + a, 0);
  const counts = areas.map((a) => Math.max(1, Math.round((count * a) / total)));
  const n = counts.reduce((s, c) => s + c, 0);

  const local = new Float32Array(n * 3);
  const letterIdx = new Float32Array(n);
  const randA = new Float32Array(n * 4);
  const randB = new Float32Array(n * 4);

  // Random slot per particle: the adaptive-quality path shortens the draw range, and
  // that must thin out every letter evenly instead of dropping the last letters.
  const slots = new Uint32Array(n);
  for (let i = 0; i < n; i++) slots[i] = i;
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = slots[i];
    slots[i] = slots[j];
    slots[j] = tmp;
  }

  const p = new Vector3();
  const nrm = new Vector3();
  let k = 0;
  letters.forEach((letter, li) => {
    const sampler = new MeshSurfaceSampler(letter.mesh).setRandomGenerator(rand).build();
    for (let i = 0; i < counts[li]; i++, k++) {
      sampler.sample(p, nrm);
      p.addScaledVector(nrm, rand() * 0.015);
      const s = slots[k];
      local[s * 3] = p.x;
      local[s * 3 + 1] = p.y;
      local[s * 3 + 2] = p.z;
      letterIdx[s] = li;
      for (let j = 0; j < 4; j++) {
        randA[s * 4 + j] = rand();
        randB[s * 4 + j] = rand();
      }
    }
  });

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3)); // required by three; unused
  geometry.setAttribute('aLocal', new BufferAttribute(local, 3));
  geometry.setAttribute('aLetter', new BufferAttribute(letterIdx, 1));
  geometry.setAttribute('aRandA', new BufferAttribute(randA, 4));
  geometry.setAttribute('aRandB', new BufferAttribute(randB, 4));

  // Keep the look identical across quality tiers: more particles -> each one smaller and dimmer.
  const density = n / 26000;
  const norm = Math.pow(density, -0.7);

  const uniforms = {
    uLetterM: { value: Array.from({ length: 6 }, () => new Matrix4()) },
    uHoverAmt: { value: new Array(6).fill(0) },
    uAssemble: { value: 0 },
    uSpread: { value: 0.55 },
    uSize: { value: 0.02 * Math.pow(density, -0.2) },
    uIntensity: { value: 1 },
    uPointer: { value: new Vector3() },
    uPointerPower: { value: 0 },
    uTime: shared.uTime,
    uScale: shared.uScale,
    uPulses: shared.uPulses,
    uColA: shared.uColA,
    uColB: shared.uColB,
    uColC: shared.uColC,
  };

  const material = new ShaderMaterial({
    uniforms,
    vertexShader: particlesVert,
    fragmentShader: particlesFrag,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });

  const points = new Points(geometry, material);
  points.frustumCulled = false; // positions are computed on the GPU
  points.renderOrder = 2;
  return { points, uniforms, count: n, norm };
}

/** Sparse volume of dust for depth and parallax. */
export function createDust(count, shared) {
  const rand = mulberry32(777);
  const pos = new Float32Array(count * 3);
  const r = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (rand() - 0.5) * 38;
    pos[i * 3 + 1] = (rand() - 0.5) * 22;
    pos[i * 3 + 2] = 10 - rand() * 58;
    for (let j = 0; j < 4; j++) r[i * 4 + j] = rand();
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(count * 3), 3));
  geometry.setAttribute('aPos', new BufferAttribute(pos, 3));
  geometry.setAttribute('aRand', new BufferAttribute(r, 4));

  const uniforms = {
    uSize: { value: 0.035 },
    uGain: { value: Math.pow(count / 2600, -0.5) },
    uTime: shared.uTime,
    uScale: shared.uScale,
    uColA: shared.uColA,
    uColB: shared.uColB,
  };
  const material = new ShaderMaterial({
    uniforms,
    vertexShader: dustVert,
    fragmentShader: dustFrag,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const points = new Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 1;
  return { points, uniforms };
}

/**
 * Nebula: a domain-warped noise cloud painted on a sphere that follows the camera
 * (an infinite backdrop). It is a soft, slow gradient, so it is rendered into a
 * third-resolution target and used as the scene background: the expensive noise
 * costs ~1/9 of a full-screen pass and the upscale only makes it softer.
 */
export function createNebula(shared, octaves = 4) {
  const uniforms = {
    uTime: shared.uTime,
    uInk: shared.uInk,
    uColA: shared.uNebA,
    uColB: shared.uNebB,
    uColC: shared.uNebC,
    uPointer: { value: new Vector2() },
    uGain: { value: 1 },
  };
  const mesh = new Mesh(
    new SphereGeometry(100, 48, 32),
    new ShaderMaterial({
      uniforms,
      defines: { HX_OCTAVES: octaves },
      vertexShader: nebulaVert,
      fragmentShader: nebulaFrag.replace('//__NOISE__', NOISE_GLSL),
      side: BackSide,
      depthWrite: false,
      depthTest: false,
    }),
  );
  mesh.frustumCulled = false;

  const scene = new Scene();
  scene.add(mesh);

  const target = new WebGLRenderTarget(2, 2, { type: HalfFloatType, depthBuffer: false });

  return {
    scene,
    mesh,
    uniforms,
    target,
    texture: target.texture,
    resize(width, height, pixelRatio) {
      target.setSize(Math.max(2, Math.ceil((width * pixelRatio) / 3)), Math.max(2, Math.ceil((height * pixelRatio) / 3)));
    },
  };
}
