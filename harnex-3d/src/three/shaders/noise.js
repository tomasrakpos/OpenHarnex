// GLSL helpers (value noise + fbm) injected into several shaders.
export const NOISE_GLSL = /* glsl */ `
float hxHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float hxNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hxHash(i + vec3(0.0, 0.0, 0.0)), hxHash(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(hxHash(i + vec3(0.0, 1.0, 0.0)), hxHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(hxHash(i + vec3(0.0, 0.0, 1.0)), hxHash(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(hxHash(i + vec3(0.0, 1.0, 1.0)), hxHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}

#ifndef HX_OCTAVES
#define HX_OCTAVES 4
#endif

float hxFbm(vec3 p) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < HX_OCTAVES; i++) {
    s += a * hxNoise(p);
    p = p * 2.03 + 17.1;
    a *= 0.5;
  }
  return s / (1.0 - pow(0.5, float(HX_OCTAVES)));
}
`;
