// Sparse space dust: gives depth and parallax, and streaks past during the fly-by.
attribute vec3 aPos;
attribute vec4 aRand;

uniform float uTime;
uniform float uSize;
uniform float uGain;
uniform float uScale;
uniform vec3 uColA;
uniform vec3 uColB;

varying vec3 vColor;
varying float vFade;

void main() {
  vec3 p = aPos + vec3(
    sin(uTime * 0.11 + aRand.x * 30.0),
    cos(uTime * 0.09 + aRand.y * 30.0),
    sin(uTime * 0.07 + aRand.z * 30.0)
  ) * 0.7;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;

  float sz = uSize * (0.4 + aRand.w * 1.3);
  gl_PointSize = clamp(sz * uScale / max(-mv.z, 0.1), 1.0, 14.0);

  float tw = 0.5 + 0.5 * sin(uTime * (0.5 + aRand.x * 1.5) + aRand.y * 50.0);
  vec3 c = mix(uColA, uColB, aRand.z);
  c = mix(c, vec3(1.0), 0.45);
  vColor = c * (0.25 + 0.75 * tw) * uGain;
  vFade = smoothstep(0.5, 3.0, -mv.z) * smoothstep(70.0, 28.0, -mv.z);
}
