import { HalfFloatType, Vector2, WebGLRenderTarget } from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

/**
 * Last stop, after tone mapping (so everything here happens in display space):
 * radial chromatic aberration, vignette, film grain (which doubles as dither
 * against banding in the dark gradients) and a global flash used by click pulses.
 */
const GradeShader = {
  name: 'HarnexGrade',
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uAberration: { value: 0.0014 },
    uVignette: { value: 0.85 },
    uGrain: { value: 0.03 },
    uFlash: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uAberration;
    uniform float uVignette;
    uniform float uGrain;
    uniform float uFlash;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec2 c = vUv - 0.5;
      float r2 = dot(c, c);
      vec2 off = c * r2 * uAberration * 7.0;
      vec3 col = vec3(
        texture2D(tDiffuse, vUv + off).r,
        texture2D(tDiffuse, vUv).g,
        texture2D(tDiffuse, vUv - off).b
      );
      col *= 1.0 - smoothstep(0.18, 0.62, r2) * uVignette;
      col += uFlash * vec3(0.55, 0.42, 0.7) * (1.0 - smoothstep(0.0, 0.5, r2));
      col += (hash12(gl_FragCoord.xy + fract(uTime) * 91.7) - 0.5) * uGrain;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export function createPipeline(renderer, scene, camera, tier, width, height, dpr) {
  const target = new WebGLRenderTarget(width * dpr, height * dpr, {
    type: HalfFloatType,
    samples: tier.msaa,
  });
  const composer = new EffectComposer(renderer, target);
  composer.setPixelRatio(dpr);
  composer.setSize(width, height);

  composer.addPass(new RenderPass(scene, camera));

  const bloom = new UnrealBloomPass(
    new Vector2(width * tier.bloomScale, height * tier.bloomScale),
    0.5, // strength
    0.4, // radius
    1.0, // threshold (linear HDR luminance)
  );
  composer.addPass(bloom);
  // The composer sizes passes at full resolution; the bloom chain runs lower.
  bloom.setSize(width * dpr * tier.bloomScale, height * dpr * tier.bloomScale);
  composer.addPass(new OutputPass());

  const grade = new ShaderPass(GradeShader);
  composer.addPass(grade);

  return {
    composer,
    bloom,
    grade,
    resize(w, h, pixelRatio) {
      composer.setPixelRatio(pixelRatio);
      composer.setSize(w, h);
      bloom.resolution.set(w * tier.bloomScale, h * tier.bloomScale);
      bloom.setSize(w * pixelRatio * tier.bloomScale, h * pixelRatio * tier.bloomScale);
    },
  };
}
