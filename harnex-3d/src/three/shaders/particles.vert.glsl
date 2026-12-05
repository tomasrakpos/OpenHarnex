// Particles that live on the surface of the letters.
// Intro: a spiral galaxy converges onto the letter surfaces.
// After that: a glowing aura that follows each letter's transform, flows with noise,
// is pushed around by the cursor and rippled by click pulses.

attribute vec3 aLocal;     // position on the letter surface, in the letter's local space
attribute vec4 aRandA;
attribute vec4 aRandB;
attribute float aLetter;

uniform mat4 uLetterM[6];  // world matrix of every letter
uniform float uHoverAmt[6]; // 0..1 hover amount of every letter
uniform float uTime;
uniform float uAssemble;   // 0..1  galaxy -> letters
uniform float uSpread;     // aura radius
uniform float uSize;       // world-space size of a particle
uniform float uScale;      // pixels per world unit at depth 1
uniform float uIntensity;
uniform vec3 uPointer;
uniform float uPointerPower;
uniform vec4 uPulses[4];
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;

varying vec3 vColor;

const float PI = 3.14159265;

float easeInOutCubic(float t) {
  return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) * 0.5;
}

mat2 rot(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

vec3 galaxy(vec4 ra, vec4 rb, float t) {
  float rad = 1.2 + pow(ra.x, 1.3) * 12.5;
  float arm = floor(ra.y * 3.0);
  float ang = arm * 2.0944 + rad * 0.5 + (rb.x - 0.5) * 0.9 + t * (1.5 / (1.0 + rad * 0.4));
  float thick = (rb.y - 0.5) * (0.3 + rad * 0.1);
  return vec3(cos(ang) * rad, thick, sin(ang) * rad - 3.0);
}

void main() {
  int li = int(aLetter + 0.5);
  vec3 target = (uLetterM[li] * vec4(aLocal, 1.0)).xyz;
  float hv = uHoverAmt[li];

  // 1. aura around the letter surface
  float th = aRandA.x * 6.2831853;
  float ph = acos(2.0 * aRandA.y - 1.0);
  vec3 dir = vec3(sin(ph) * cos(th), sin(ph) * sin(th), cos(ph));
  float dist = pow(aRandA.z, 2.2) * uSpread * (1.0 + hv * 0.7);
  vec3 q = target * 0.8 + aRandA.xyz * 9.0;
  vec3 flow = vec3(
    sin(q.y * 2.1 + uTime * 0.55),
    sin(q.z * 1.9 + uTime * 0.47),
    sin(q.x * 2.3 + uTime * 0.60)
  ) * (0.03 + dist * 0.2);
  vec3 aura = target + dir * dist + flow;

  // 2. intro: galaxy -> aura along a swirling arc
  float delay = aRandB.z * 0.42;
  float t = clamp((uAssemble - delay) / 0.58, 0.0, 1.0);
  float e = easeInOutCubic(t);
  vec3 s = galaxy(aRandA, aRandB, uTime);
  s.xz = rot(-e * 2.6) * s.xz;
  vec3 pos = mix(s, aura, e);
  pos.y += sin(e * PI) * (aRandB.w - 0.5) * 2.4;

  // 3. cursor: push away + swirl around it
  vec3 toP = pos - uPointer;
  float dp = length(toP);
  float f = exp(-dp * dp * 1.1) * uPointerPower * smoothstep(0.7, 1.0, e);
  vec3 nrm = toP / max(dp, 1e-3);
  pos += nrm * f * 0.5 + cross(nrm, vec3(0.0, 0.0, 1.0)) * f * 0.22;

  // 4. click / burst pulses
  float glow = 0.0;
  for (int i = 0; i < 4; i++) {
    float age = uPulses[i].w;
    if (age >= 0.0) {
      vec3 d = pos - uPulses[i].xyz;
      float dd = length(d);
      float ring = dd - age * 5.5;
      float w = exp(-ring * ring * 1.3) * exp(-age * 0.9);
      pos += d / max(dd, 1e-3) * w * 0.5;
      glow += w;
    }
  }

  vec4 mv = viewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;

  float sz = uSize * (0.55 + aRandB.x * 0.9) * (1.0 + glow * 1.4);
  sz *= mix(1.7, 1.0, e);
  gl_PointSize = clamp(sz * uScale / max(-mv.z, 0.1), 1.0, 72.0);

  // colour follows the letter (violet -> orchid -> orange across the word)
  float gx = clamp((aLetter + aLocal.x * 0.8 + 0.5) / 6.0 + (aRandB.y - 0.5) * 0.18, 0.0, 1.0);
  vec3 col = mix(mix(uColA, uColC, smoothstep(0.0, 0.5, gx)), uColB, smoothstep(0.5, 1.0, gx));
  float spark = step(0.965, aRandB.w);
  col = mix(col, vec3(1.0, 0.93, 0.96), spark * 0.75);
  float tw = 0.7 + 0.3 * sin(uTime * (1.2 + aRandA.w * 3.0) + aRandA.x * 40.0);
  float fly = mix(1.7, 1.0, e);
  vColor = col * tw * fly * uIntensity * (1.0 + glow * 3.0 + spark * 1.4 + hv * 1.1);
}
