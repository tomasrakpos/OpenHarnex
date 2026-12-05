import { Color, DoubleSide, MeshPhysicalMaterial } from 'three';
import { NOISE_GLSL } from './shaders/noise.js';
import { BRAND } from './palette.js';

/**
 * "Liquid chrome" for the Harnex letters.
 *
 * A stock MeshPhysicalMaterial (metal + thin-film iridescence, lit by the
 * procedural studio environment) patched through `onBeforeCompile` with:
 *
 *  - a noise-driven normal wobble so flat faces reflect like slow mercury,
 *  - concentric ripples that travel across the metal when the user clicks,
 *  - a dissolve with a glowing burn edge, used for the intro materialisation,
 *  - a hover glow and a periodic diagonal "shine" sweep.
 *
 * Every letter owns one material instance (own `uReveal` / `uHover`), but all of
 * them share one compiled program thanks to `customProgramCacheKey`.
 */

const VERT_PARS = /* glsl */ `
varying vec3 vObj;
varying vec3 vObjNormal;
varying vec3 vWorld;
varying vec3 vAxisX;
varying vec3 vAxisY;
`;

const VERT_MAIN = /* glsl */ `
vObj = position;
vObjNormal = objectNormal;
vWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
vAxisX = normalize(mat3(modelViewMatrix) * vec3(1.0, 0.0, 0.0));
vAxisY = normalize(mat3(modelViewMatrix) * vec3(0.0, 1.0, 0.0));
`;

const FRAG_PARS = /* glsl */ `
uniform float uTime;
uniform float uReveal;
uniform float uSeed;
uniform float uHover;
uniform float uSweep;
uniform float uSweepAmp;
uniform float uLiquid;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uCursor;
uniform float uCursorPower;
uniform vec4 uPulses[4];
varying vec3 vObj;
varying vec3 vObjNormal;
varying vec3 vWorld;
varying vec3 vAxisX;
varying vec3 vAxisY;
${NOISE_GLSL}
`;

// Runs right after clipping planes: the dissolve decides what exists at all.
const FRAG_DISSOLVE = /* glsl */ `
float hxDn = hxFbm(vObj * 1.7 + vec3(uSeed * 11.0, 3.0, 5.0));
hxDn = mix(hxDn, vObj.x * 0.35 + 0.5, 0.25);
float hxThr = uReveal * 1.35 - 0.1;
if (hxDn > hxThr) discard;
float hxEdge = 1.0 - smoothstep(0.0, 0.09, hxThr - hxDn);
`;

// Runs after the normal maps: liquid wobble + click ripples bend the normal.
const FRAG_LIQUID = /* glsl */ `
{
  float hxFlat = pow(abs(vObjNormal.z), 6.0);
  vec3 hxP = vObj * 1.35 + vec3(0.0, 0.0, uTime * 0.07);
  float hxN0 = hxNoise(hxP);
  float hxNx = hxNoise(hxP + vec3(0.09, 0.0, 0.0));
  float hxNy = hxNoise(hxP + vec3(0.0, 0.09, 0.0));
  vec2 hxSlope = vec2(hxNx - hxN0, hxNy - hxN0) / 0.09;
  vec3 hxPert = (vAxisX * hxSlope.x + vAxisY * hxSlope.y) * (0.16 * uLiquid) * hxFlat;

  for (int i = 0; i < 4; i++) {
    float age = uPulses[i].w;
    if (age >= 0.0) {
      vec3 d = vWorld - uPulses[i].xyz;
      float dist = length(d);
      float ring = dist - age * 5.5;
      float env = exp(-ring * ring * 1.6) * exp(-age * 0.85);
      float rs = cos(ring * 7.0) * env;
      vec3 dirV = (viewMatrix * vec4(d / max(dist, 1e-3), 0.0)).xyz;
      hxPert += dirV * rs * 0.3 * (0.35 + 0.65 * hxFlat);
    }
  }
  normal = normalize(normal + hxPert);
}
`;

// Runs after emissivemap: everything that glows.
const FRAG_EMISSIVE = /* glsl */ `
{
  vec3 hxV = normalize(vViewPosition);
  float hxFres = pow(1.0 - clamp(abs(dot(normal, hxV)), 0.0, 1.0), 3.0);
  float hxGrad = clamp(vObj.x * 0.45 + 0.5 + (hxDn - 0.5) * 0.8, 0.0, 1.0);
  vec3 hxCol = mix(uColA, uColB, hxGrad);

  // dissolve burn edge (only while materialising)
  totalEmissiveRadiance += hxCol * (hxEdge * 2.8) * step(uReveal, 0.995);

  // hover
  totalEmissiveRadiance += hxCol * uHover * (0.08 + hxFres * 1.1);

  // cursor glow: a soft, capped "light" that follows the pointer. A physical point
  // light on a near-mirror metal produces ~1000x HDR hotspots, so this is hand-made.
  {
    vec3 hxL = uCursor - vWorld;
    float hxD = length(hxL);
    vec3 hxLv = (viewMatrix * vec4(hxL / max(hxD, 1e-3), 0.0)).xyz;
    vec3 hxH = normalize(hxLv + hxV);
    float hxAtt = 1.0 / (1.0 + hxD * hxD * 0.3);
    float hxSpec = pow(max(dot(normal, hxH), 0.0), 70.0);
    float hxDiff = pow(max(dot(normal, hxLv), 0.0), 3.0);
    totalEmissiveRadiance += mix(vec3(1.0, 0.95, 1.0), hxCol, 0.35) * (hxSpec * 0.9 + hxDiff * 0.1) * hxAtt * uCursorPower;
  }

  // periodic diagonal shine
  float hxS = dot(vWorld.xy, vec2(0.8, 0.6));
  float hxBand = exp(-pow((hxS - uSweep) / 0.55, 2.0));
  totalEmissiveRadiance += vec3(1.0, 0.93, 0.98) * hxBand * 0.45 * uSweepAmp;

  // click / burst pulses
  for (int i = 0; i < 4; i++) {
    float age = uPulses[i].w;
    if (age >= 0.0) {
      float dist = length(vWorld - uPulses[i].xyz);
      float ring = dist - age * 5.5;
      float g = exp(-ring * ring * 2.2) * exp(-age * 1.1);
      totalEmissiveRadiance += mix(uColA, uColB, 0.5 + 0.5 * sin(dist * 0.8 - age)) * g * 1.8;
    }
  }
}
`;

/**
 * @param {object} shared  uniforms shared by every letter: { uTime, uPulses, uSweep, uSweepAmp }
 * @param {number} seed    per-letter noise offset so each letter dissolves differently
 */
export function createGlyphMaterial(shared, seed = 0) {
  const material = new MeshPhysicalMaterial({
    color: 0xffffff,
    metalness: 1,
    roughness: 0.16,
    iridescence: 1,
    iridescenceIOR: 1.55,
    iridescenceThicknessRange: [220, 720],
    vertexColors: true,
    side: DoubleSide,
  });

  const own = {
    uReveal: { value: 1 },
    uHover: { value: 0 },
    uSeed: { value: seed },
    uLiquid: { value: 1 },
    uColA: { value: new Color().copy(BRAND.violet) },
    uColB: { value: new Color().copy(BRAND.orange) },
  };
  material.userData.hx = own;

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared, own);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${FRAG_DISSOLVE}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${FRAG_LIQUID}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${FRAG_EMISSIVE}`);
  };
  material.customProgramCacheKey = () => 'harnex-glyph-v1';

  return material;
}
