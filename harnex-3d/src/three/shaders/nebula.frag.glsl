// Slow, domain-warped nebula painted on a sphere that follows the camera.
// Kept far below the bloom threshold: it is atmosphere, not a light source.
uniform float uTime;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;
uniform vec3 uInk;
uniform vec2 uPointer;
uniform float uGain;
varying vec3 vDir;

//__NOISE__

void main() {
  vec3 d = normalize(vDir);
  vec3 p = d * 2.1 + vec3(uPointer * 0.18, uTime * 0.018);

  float w1 = hxFbm(p + vec3(0.0, 0.0, uTime * 0.025));
  float w2 = hxFbm(p * 1.7 + w1 * 1.7 + vec3(5.2, 1.3, 0.0));
  float n = hxFbm(p * 1.15 + w2 * 2.1);

  float g1 = smoothstep(-0.25, 0.9, dot(d, normalize(vec3(-0.55, 0.5, -0.67))));
  float g2 = smoothstep(-0.15, 0.95, dot(d, normalize(vec3(0.7, -0.4, -0.59))));
  float g3 = smoothstep(0.1, 1.0, dot(d, vec3(0.0, 0.0, -1.0)));

  vec3 col = vec3(0.0);
  col += uColA * g1 * (0.18 + n * 0.85);
  col += uColB * g2 * (0.12 + n * 0.7);
  col += uColC * g3 * w2 * 0.28;

  // dark filaments carved by the warp
  col *= 0.55 + 0.9 * smoothstep(0.25, 0.75, n);

  gl_FragColor = vec4(uInk + col * uGain, 1.0);
}
