// Lobby-only WebGL1 "Plasma" background shader — plain WebGL1 fullscreen triangle,
// zero external libraries, synced with the site accent ("ember" orange | "violet" purple)
// and light/dark theme, with suppressed whitish crests/grain and low-lag frame pacing.
import * as React from "react";
import type { Accent } from "@/lib/useAccent";

export const PLASMA_VERTEX_SHADER = `
attribute vec2 a_position;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

// Exact "Plasma" fragment shader (21st.dev Shader Builder — packed WebGL1 uniforms).
export const PLASMA_FRAGMENT_SHADER = `// "Plasma" — made with the 21st.dev Shader Builder
// Packed WebGL1 uniforms (the shader exposes readable u_* aliases as macros):
//   u_colors[8] (first 4 used)
//   vec3(0.086, 0.043, 0.043)
//   vec3(0.761, 0.251, 0.165)
//   vec3(0.957, 0.616, 0.216)
//   vec3(1.000, 0.910, 0.761)
//   u_scene = vec4(canvas width, canvas height, seconds * 0.86, 4.0)
//   u_shape = vec4(1.50, 0.48, 0.50, 0.00)
//   u_surface = vec4(2.40, 0.92, -0.50, 1.00)
//   u_finish = vec4(3.04, 0.61, 0.016, 0.35)
//   u_transform = vec4(7.0, 0.00, 0.16, 0.0)
//   u_space = vec4(0.00, 0.00, pointer x, pointer y)
//   u_cursor = vec4(presence, 4.0, 0.65, 0.30)

#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec3 u_colors[8];
// Seven packed vectors + eight colour vectors = 15 fragment uniform vectors,
// one below WebGL1's guaranteed minimum. Macros preserve the public u_* API.
uniform vec4 u_scene;      // resolution.xy, time, colour count
uniform vec4 u_shape;      // scale, intensity, paramA, warp
uniform vec4 u_surface;    // detail, contrast, brightness, saturation
uniform vec4 u_finish;     // hue, vignette, blur, grain
uniform vec4 u_transform;  // seed, rotation, drift, OKLab toggle
uniform vec4 u_space;      // offset.xy, pointer.xy
uniform vec4 u_cursor;

#define u_resolution u_scene.xy
#define u_time u_scene.z
#define u_colorCount u_scene.w
#define u_scale u_shape.x
#define u_intensity u_shape.y
#define u_paramA u_shape.z
#define u_warp u_shape.w
#define u_detail u_surface.x
#define u_contrast u_surface.y
#define u_brightness u_surface.z
#define u_saturation u_surface.w
#define u_hue u_finish.x
#define u_vignette u_finish.y
#define u_blur u_finish.z
#define u_grain u_finish.w
#ifdef GL_FRAGMENT_PRECISION_HIGH
#define u_seed u_transform.x
#else
// Keep hash inputs inside mediump's guaranteed ±2^14 range.
#define u_seed mod(u_transform.x, 31.0)
#endif
#define u_rotate u_transform.y
#define u_drift u_transform.z
#define u_oklab u_transform.w
#define u_offset u_space.xy
#define u_mouse u_space.zw
#define u_cursorPresence u_cursor.x
#define u_cursorEffect u_cursor.y
#define u_cursorStrength u_cursor.z
#define u_cursorRadius u_cursor.w

float hash21(vec2 p) {
#ifndef GL_FRAGMENT_PRECISION_HIGH
  p = mod(p, 31.0);
#endif
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

// Even, un-structured white noise for film grain (Dave Hoskins hash12). The
// multiply hash above is fine for value noise but shows a faint axis-aligned
// mesh at integer fragment coords, which reads as a net over flat areas.
float grainHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
#ifndef GL_FRAGMENT_PRECISION_HIGH
  p = mod(p, 31.0);
#endif
  float n = sin(dot(p, vec2(41.0, 289.0)));
  return fract(vec2(15731.743, 7892.321) * n);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p = p * 2.03 + vec2(17.0, 9.2);
    a *= 0.5;
  }
  return v;
}

// --- OKLab colour mixing (perceptual), gated by u_oklab -----------------------
vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)),
    step(0.04045, c));
}
vec3 linearToSrgb(vec3 c) {
  // max() guards the sRGB branch: out-of-gamut OKLab interpolations can send a
  // channel negative, and pow(negative, …) is NaN which mix()/step() would
  // then propagate. The linear branch clips such channels to 0 downstream.
  return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055,
    step(0.0031308, c));
}
vec3 linToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  l = pow(max(l, 0.0), 1.0 / 3.0);
  m = pow(max(m, 0.0), 1.0 / 3.0);
  s = pow(max(s, 0.0), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s);
}
vec3 oklabToLin(vec3 c) {
  float l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
  float m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
  float s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;
  l = l * l * l; m = m * m * m; s = s * s * s;
  return vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);
}
vec3 mixColour(vec3 a, vec3 b, float t) {
  if (u_oklab > 0.5) {
    vec3 la = linToOklab(srgbToLinear(a));
    vec3 lb = linToOklab(srgbToLinear(b));
    return clamp(linearToSrgb(oklabToLin(mix(la, lb, t))), 0.0, 1.0);
  }
  return mix(a, b, t);
}

// Mix through the recipe colours; x is clamped to 0..1. WebGL1 forbids
// dynamic uniform indexing in fragment shaders, hence the constant loop.
vec3 palette(float x) {
  float n = max(u_colorCount - 1.0, 1.0);
  float f = clamp(x, 0.0, 1.0) * n;
  vec3 col = u_colors[0];
  for (int i = 0; i < 7; i++) {
    if (float(i) < n)
      col = mixColour(col, u_colors[i + 1],
        smoothstep(0.0, 1.0, clamp(f - float(i), 0.0, 1.0)));
  }
  return col;
}

vec3 hueRotate(vec3 col, float a) {
  const mat3 toYIQ = mat3(0.299, 0.596, 0.211,
                          0.587, -0.274, -0.523,
                          0.114, -0.322, 0.312);
  const mat3 toRGB = mat3(1.0, 1.0, 1.0,
                          0.956, -0.272, -1.106,
                          0.621, -0.647, 1.703);
  vec3 yiq = toYIQ * col;
  float ca = cos(a), sa = sin(a);
  yiq = vec3(yiq.x, yiq.y * ca - yiq.z * sa, yiq.y * sa + yiq.z * ca);
  return toRGB * yiq;
}

vec3 shade(vec2 uv, vec2 p, float t) {
  float k = 2.0 + u_intensity * 6.0;
  float v = sin(p.x * k + t) + sin(p.y * k * 0.8 - t * 0.7)
    + sin((p.x + p.y) * k * 0.6 + t * 0.5)
    + sin(length(p) * k * 1.2 - t);
  return palette(0.5 + 0.5 * sin(v + u_seed));
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution.xy;
  vec2 screenUv = uv;
  vec2 p = (gl_FragCoord.xy - 0.5 * u_resolution.xy)
    / min(u_resolution.x, u_resolution.y);
  float cursorMask = 0.0;

  // Cursor modes 1–3 are local distortions. Push shifts the same screen-space
  // coordinates before field transforms, so Zoom/Rotate don't change its feel.
  if (u_cursorPresence > 0.001) {
    // u_mouse is normalized to -1..1 in canvas space. Convert it to the same
    // aspect-corrected screen space as p so effects stay under the cursor.
    vec2 cursor = (0.5 * u_mouse * u_resolution.xy)
      / min(u_resolution.x, u_resolution.y);
    vec2 cursorDelta = p - cursor;
    if (u_cursorEffect < 0.5) {
      p += cursor * u_cursorPresence * u_cursorStrength * 0.55;
    } else {
      float cursorDistance = length(cursorDelta);
      vec2 cursorDirection = cursorDelta / max(cursorDistance, 0.0001);
      cursorMask = u_cursorPresence
        * (1.0 - smoothstep(0.0, u_cursorRadius, cursorDistance));
      if (u_cursorEffect < 1.5) {
        p -= cursorDirection * cursorMask * u_cursorStrength * 0.24;
      } else if (u_cursorEffect < 2.5) {
        float cursorAngle = cursorMask * u_cursorStrength * 2.2;
        float cc = cos(cursorAngle), cs = sin(cursorAngle);
        p = cursor + mat2(cc, -cs, cs, cc) * cursorDelta;
      } else if (u_cursorEffect < 3.5) {
        float ripple = sin(
          cursorDistance / max(u_cursorRadius, 0.001) * 18.0 - u_time * 5.0);
        p -= cursorDirection * ripple * cursorMask * u_cursorStrength * 0.07;
      }
    }
  }

  // Keep presets that read uv (rather than p) in the same warped space.
  uv = p * min(u_resolution.x, u_resolution.y) / u_resolution.xy + 0.5;
  p *= u_scale;
  // Field transform: rotate, pan, pointer push, slow drift.
  if (abs(u_rotate) > 0.0001) {
    float cr = cos(u_rotate), sr = sin(u_rotate);
    p = mat2(cr, -sr, sr, cr) * p;
  }
  p += u_offset;
  if (u_drift > 0.0001)
    p += u_drift * vec2(sin(u_time * 0.31), cos(u_time * 0.23));
  // Organic domain warp.
  if (u_warp > 0.0) {
    p += u_warp * (vec2(
      fbm(p * u_detail + u_seed),
      fbm(p * u_detail + vec2(5.2, 1.3))) - 0.5);
  }
  // Shade, with an optional soft 5-tap blur.
  vec3 col;
  if (u_blur > 0.0) {
    float e = u_blur;
    float pe = e * u_scale;
    vec2 uvE = vec2(e) * min(u_resolution.x, u_resolution.y) / u_resolution.xy;
    col  = shade(uv, p, u_time) * 0.36;
    col += shade(uv + vec2(uvE.x, 0.0), p + vec2(pe, 0.0), u_time) * 0.16;
    col += shade(uv - vec2(uvE.x, 0.0), p - vec2(pe, 0.0), u_time) * 0.16;
    col += shade(uv + vec2(0.0, uvE.y), p + vec2(0.0, pe), u_time) * 0.16;
    col += shade(uv - vec2(0.0, uvE.y), p - vec2(0.0, pe), u_time) * 0.16;
  } else {
    col = shade(uv, p, u_time);
  }
  // Post: contrast, saturation, hue, brightness, vignette, grain.
  if (abs(u_contrast - 1.0) > 0.0001)
    col = (col - 0.5) * u_contrast + 0.5;
  if (abs(u_saturation - 1.0) > 0.0001) {
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(luma), col, u_saturation);
  }
  if (abs(u_hue) > 0.0001)
    col = hueRotate(col, u_hue);
  if (abs(u_brightness) > 0.0001)
    col += u_brightness;
  if (u_vignette > 0.0001) {
    float vd = length(screenUv - 0.5) * 1.41421356;
    col *= 1.0 - u_vignette * smoothstep(0.35, 1.0, vd);
  }
  if (u_cursorPresence > 0.001 && u_cursorEffect > 3.5)
    col += (vec3(0.18) + col * 0.12) * cursorMask * u_cursorStrength;
  if (u_grain > 0.0001)
    col += (grainHash(
      gl_FragCoord.xy + vec2(u_seed * 17.0, u_seed * 31.0)) - 0.5) * u_grain;
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

export interface PlasmaThemePreset {
  /** 4 RGB stops [r, g, b] in 0..1 (remaining 4 uniform slots stay zero). */
  colors: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  /** [detail, contrast, brightness, saturation] */
  surface: readonly [number, number, number, number];
  /** [hue, vignette, blur, grain] */
  finish: readonly [number, number, number, number];
  /** CSS fallback gradient if WebGL1 is unavailable. */
  fallbackCss: string;
}

/**
 * Accent-synced presets:
 * - Removes the 174° (`3.04 rad`) hue shift that turned the original orange recipe blue (`u_hue = 0.0`).
 * - Suppresses the pale cream-white crest (`#FFE8C2`) and heavy white noise (`0.35` -> `0.055`)
 *   so wave peaks stay rich, saturated orange (`ember`) or royal purple (`violet`) with zero milky wash.
 * - Sets `u_blur = 0.0` so the smooth analytic sine plasma runs 1 `shade()` sample/pixel instead of 5 (5× faster).
 */
export function getPlasmaPreset(accent: Accent, light: boolean): PlasmaThemePreset {
  if (light) {
    if (accent === "ember") {
      return {
        colors: [
          [0.969, 0.969, 0.980],
          [0.980, 0.941, 0.918],
          [0.976, 0.886, 0.831],
          [0.965, 0.824, 0.733],
        ],
        surface: [2.4, 0.92, 0.0, 1.0],
        finish: [0.0, 0.05, 0.0, 0.018],
        fallbackCss:
          "radial-gradient(ellipse 56% 44% at 50% 44%, rgba(224, 83, 26, 0.14) 0%, transparent 74%), #f6f7fb",
      };
    }
    return {
      colors: [
        [0.965, 0.969, 0.988],
        [0.941, 0.933, 0.992],
        [0.894, 0.871, 0.988],
        [0.839, 0.796, 0.984],
      ],
      surface: [2.4, 0.92, 0.0, 1.0],
      finish: [0.0, 0.05, 0.0, 0.018],
      fallbackCss:
        "radial-gradient(ellipse 56% 44% at 50% 44%, rgba(124, 77, 255, 0.14) 0%, transparent 74%), #f6f7fb",
    };
  }

  if (accent === "ember") {
    return {
      colors: [
        [0.086, 0.043, 0.043], // #160B0B deep dark base
        [0.761, 0.251, 0.165], // #C2402A deep terracotta-ember
        [0.957, 0.565, 0.192], // #F49031 rich warm orange
        [0.988, 0.675, 0.245], // #FCAC3E molten amber crest (replaces pale whitish #FFE8C2)
      ],
      surface: [2.4, 0.92, -0.5, 1.0],
      finish: [0.0, 0.61, 0.0, 0.04],
      fallbackCss:
        "radial-gradient(ellipse 58% 46% at 50% 44%, rgba(217, 82, 29, 0.24) 0%, rgba(194, 64, 42, 0.08) 48%, transparent 76%), #0a0c12",
    };
  }

  return {
    colors: [
      [0.043, 0.035, 0.086], // #0B0916 deep midnight base
      [0.435, 0.225, 0.795], // #6F39CB deep royal indigo
      [0.655, 0.390, 0.965], // #A763F6 electric violet
      [0.785, 0.495, 0.996], // #C87EFE luminous amethyst crest (zero white wash)
    ],
    surface: [2.4, 0.92, -0.5, 1.0],
    finish: [0.0, 0.61, 0.0, 0.04],
    fallbackCss:
      "radial-gradient(ellipse 58% 46% at 50% 44%, rgba(124, 77, 255, 0.24) 0%, rgba(90, 69, 242, 0.08) 48%, transparent 76%), #0a0c12",
  };
}

/**
 * Computes an adaptive backing-store size:
 * - Caps `devicePixelRatio` at `2` (per spec).
 * - Applies a pixel budget (`1280×800` normal, `640×360` low-end) so grain stays crisp 1:1
 *   on standard viewports while avoiding multi-megapixel Retina GPU fill lag.
 */
export function computePlasmaBufferSize(
  cssWidth: number,
  cssHeight: number,
  rawDpr: number,
  lowEnd = false,
): { width: number; height: number; dpr: number } {
  const cappedDpr = Math.min(Math.max(rawDpr || 1, 1), 2);
  const safeW = Math.max(1, Math.floor(cssWidth));
  const safeH = Math.max(1, Math.floor(cssHeight));
  let width = Math.max(1, Math.round(safeW * cappedDpr));
  let height = Math.max(1, Math.round(safeH * cappedDpr));

  const maxPixels = lowEnd ? 640 * 360 : 1280 * 800;
  const totalPixels = width * height;
  if (totalPixels > maxPixels) {
    const scale = Math.sqrt(maxPixels / totalPixels);
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
  }
  return { width, height, dpr: cappedDpr };
}

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export interface PlasmaShaderBackgroundProps {
  accent: Accent;
  light?: boolean;
  /** Pauses the RAF loop immediately when false (e.g. during GlassIntro or Lobby exit fade). */
  active?: boolean;
  lowEnd?: boolean;
  className?: string;
}

const FRAME_INTERVAL_MS = 1000 / 30;

export const PlasmaShaderBackground = React.memo(function PlasmaShaderBackground({
  accent,
  light = false,
  active = true,
  lowEnd = false,
  className,
}: PlasmaShaderBackgroundProps) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const [webglFailed, setWebglFailed] = React.useState(false);
  // Bumped when the GPU drops the context (tab backgrounded for a long time,
  // driver reset, VRAM pressure, a second heavy canvas on the page). Without a
  // remount the canvas stays black forever — or, right after a theme flip,
  // keeps its pre-flip frame and the lobby's title becomes unreadable. The
  // socket is the same on every attempt, so only a real failure counts.
  const [contextEpoch, setContextEpoch] = React.useState(0);
  const contextLossesRef = React.useRef(0);

  const preset = React.useMemo(() => getPlasmaPreset(accent, light), [accent, light]);
  const targetPresetRef = React.useRef<PlasmaThemePreset>(preset);
  targetPresetRef.current = preset;

  const activeRef = React.useRef(active);
  activeRef.current = active;

  const wakeRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    wakeRef.current?.();
  }, [preset, active]);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const contextAttrs: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: "low-power",
    };

    const gl =
      (canvas.getContext("webgl", contextAttrs) as WebGLRenderingContext | null) ||
      (canvas.getContext("experimental-webgl", contextAttrs) as WebGLRenderingContext | null);

    if (!gl) {
      setWebglFailed(true);
      return;
    }

    /*
     * The frame on screen is the last one the GPU drew. When the context dies
     * that frame is all a visitor sees: a stale, pre-theme-flip image. Two
     * recoveries are needed, and neither can wait for a reload:
     *   - the browser says it restored the context → ask for a repaint;
     *   - it never will (lost without `webglcontextrestored`) → remount, and
     *     fall back to the CSS gradient after the third loss so a broken GPU
     *     cannot loop forever.
     */
    const onContextLost = (event: Event) => {
      event.preventDefault();
      contextLossesRef.current += 1;
      if (contextLossesRef.current > 2) setWebglFailed(true);
    };
    const onContextRestored = () => {
      // The browser re-created the context but everything WE made on it
      // (program, buffers, uniforms) is gone. Remount so the effect rebuilds
      // the pipeline; `wakeRef` alone would repaint into a dead pipeline.
      setContextEpoch((epoch) => epoch + 1);
    };
    canvas.addEventListener("webglcontextlost", onContextLost, false);
    canvas.addEventListener("webglcontextrestored", onContextRestored, false);

    const vs = compileShader(gl, gl.VERTEX_SHADER, PLASMA_VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, PLASMA_FRAGMENT_SHADER);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      setWebglFailed(true);
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      setWebglFailed(true);
      return;
    }

    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      setWebglFailed(true);
      return;
    }

    gl.useProgram(program);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);

    // Fullscreen triangle covering [-1, 1]^2 in clip space with 3 vertices (no diagonal quad seam).
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

    const posLoc = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const uColorsLoc = gl.getUniformLocation(program, "u_colors[0]");
    const uSceneLoc = gl.getUniformLocation(program, "u_scene");
    const uShapeLoc = gl.getUniformLocation(program, "u_shape");
    const uSurfaceLoc = gl.getUniformLocation(program, "u_surface");
    const uFinishLoc = gl.getUniformLocation(program, "u_finish");
    const uTransformLoc = gl.getUniformLocation(program, "u_transform");
    const uSpaceLoc = gl.getUniformLocation(program, "u_space");
    const uCursorLoc = gl.getUniformLocation(program, "u_cursor");

    // Constant uniforms from the Plasma recipe (Cursor: off -> presence = 0.0).
    gl.uniform4f(uShapeLoc, 1.5, 0.48, 0.5, 0.0);
    gl.uniform4f(uTransformLoc, 7.0, 0.0, 0.16, 0.0);
    gl.uniform4f(uSpaceLoc, 0.0, 0.0, 0.0, 0.0);
    gl.uniform4f(uCursorLoc, 0.0, 4.0, 0.65, 0.3);

    // Pre-allocated uniform arrays (zero per-frame allocations / GC pressure).
    const colorsBuf = new Float32Array(24);
    const surfaceBuf = new Float32Array(4);
    const finishBuf = new Float32Array(4);

    const initPreset = targetPresetRef.current;
    for (let i = 0; i < 4; i++) {
      colorsBuf[i * 3] = initPreset.colors[i][0];
      colorsBuf[i * 3 + 1] = initPreset.colors[i][1];
      colorsBuf[i * 3 + 2] = initPreset.colors[i][2];
      surfaceBuf[i] = initPreset.surface[i];
      finishBuf[i] = initPreset.finish[i];
    }

    let bufW = 0;
    let bufH = 0;
    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      const next = computePlasmaBufferSize(
        rect.width || window.innerWidth || 1280,
        rect.height || window.innerHeight || 720,
        window.devicePixelRatio || 1,
        lowEnd,
      );
      if (next.width !== bufW || next.height !== bufH) {
        bufW = next.width;
        bufH = next.height;
        canvas.width = bufW;
        canvas.height = bufH;
        gl.viewport(0, 0, bufW, bufH);
        return true;
      }
      return false;
    };

    const reducedMotionQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    let reducedMotion = Boolean(reducedMotionQuery?.matches);

    let rafId = 0;
    let disposed = false;
    let elapsedSec = 0;
    let lastFrameNow = 0;
    let lastTickNow = 0;
    let typingPauseUntil = 0;

    const stepPaletteTransition = (dtSec: number): boolean => {
      const target = targetPresetRef.current;
      const alpha = Math.min(1, dtSec * 8.5);
      let stillTransitioning = false;

      for (let i = 0; i < 4; i++) {
        for (let c = 0; c < 3; c++) {
          const idx = i * 3 + c;
          const goal = target.colors[i][c];
          const diff = goal - colorsBuf[idx];
          if (Math.abs(diff) > 0.0015) {
            colorsBuf[idx] += diff * alpha;
            stillTransitioning = true;
          } else {
            colorsBuf[idx] = goal;
          }
        }
        const sGoal = target.surface[i];
        const sDiff = sGoal - surfaceBuf[i];
        if (Math.abs(sDiff) > 0.0015) {
          surfaceBuf[i] += sDiff * alpha;
          stillTransitioning = true;
        } else {
          surfaceBuf[i] = sGoal;
        }

        const fGoal = target.finish[i];
        const fDiff = fGoal - finishBuf[i];
        if (Math.abs(fDiff) > 0.001) {
          finishBuf[i] += fDiff * alpha;
          stillTransitioning = true;
        } else {
          finishBuf[i] = fGoal;
        }
      }
      return stillTransitioning;
    };

    const drawFrame = (dtSec: number): boolean => {
      if (disposed || gl.isContextLost()) return false;
      syncSize();
      const transitioning = stepPaletteTransition(dtSec);

      gl.uniform3fv(uColorsLoc, colorsBuf);
      gl.uniform4f(uSceneLoc, bufW, bufH, elapsedSec * 0.86, 4.0);
      gl.uniform4fv(uSurfaceLoc, surfaceBuf);
      gl.uniform4fv(uFinishLoc, finishBuf);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return transitioning;
    };

    const shouldAnimate = () =>
      !disposed &&
      activeRef.current &&
      document.visibilityState !== "hidden" &&
      !reducedMotion;

    const stopLoop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastTickNow = 0;
    };

    const tick = (now: number) => {
      rafId = 0;
      if (disposed) return;

      const dtSec = lastTickNow > 0 ? Math.min((now - lastTickNow) / 1000, 0.1) : 1 / 30;
      lastTickNow = now;

      if (now < typingPauseUntil) {
        if (shouldAnimate()) {
          rafId = window.requestAnimationFrame(tick);
        }
        return;
      }

      if (now - lastFrameNow >= FRAME_INTERVAL_MS - 1) {
        if (!reducedMotion && activeRef.current) {
          elapsedSec += Math.min((now - (lastFrameNow || now)) / 1000, 0.1);
        }
        lastFrameNow = now;
        const transitioning = drawFrame(dtSec);
        if (!shouldAnimate() && !transitioning) {
          stopLoop();
          return;
        }
        if (transitioning && !shouldAnimate() && document.visibilityState !== "hidden") {
          rafId = window.requestAnimationFrame(tick);
          return;
        }
      }

      if (shouldAnimate()) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const wake = () => {
      if (disposed || document.visibilityState === "hidden") {
        stopLoop();
        return;
      }
      // Paint immediately if idle so resize / theme / accent updates never wait for a timer.
      if (!rafId) {
        lastFrameNow = 0;
        const transitioning = drawFrame(1);
        if (shouldAnimate() || transitioning) {
          rafId = window.requestAnimationFrame(tick);
        }
      }
    };
    wakeRef.current = wake;

    // Paint initial frame immediately so backdrop is ready behind GlassIntro / Lobby.
    syncSize();
    drawFrame(1);
    if (shouldAnimate()) {
      rafId = window.requestAnimationFrame(tick);
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        stopLoop();
      } else {
        lastTickNow = 0;
        lastFrameNow = 0;
        wake();
      }
    };

    const onReducedMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      if (reducedMotion) {
        stopLoop();
        drawFrame(1);
      } else {
        wake();
      }
    };

    // Brief 140ms yield while typing in the Lobby composer so keystrokes have 0ms GPU contention.
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT")) {
        typingPauseUntil = performance.now() + 140;
      }
    };

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        if (syncSize()) drawFrame(1);
      });
      resizeObserver.observe(canvas);
    } else {
      window.addEventListener("resize", wake, { passive: true });
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("keydown", onKeyDown, { passive: true });
    reducedMotionQuery?.addEventListener?.("change", onReducedMotionChange);

    return () => {
      disposed = true;
      wakeRef.current = null;
      stopLoop();
      resizeObserver?.disconnect();
      window.removeEventListener("resize", wake);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("keydown", onKeyDown);
      reducedMotionQuery?.removeEventListener?.("change", onReducedMotionChange);

      if (!gl.isContextLost()) {
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        if (buffer) gl.deleteBuffer(buffer);
        gl.useProgram(null);
        gl.deleteProgram(program);
      }
      // Release VRAM/GPU context slot only when the <canvas> is actually detached from the DOM
      // (avoids losing the shared <canvas> context during React 18 StrictMode double-effect).
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      queueMicrotask(() => {
        if (!canvas.isConnected && !gl.isContextLost()) {
          gl.getExtension("WEBGL_lose_context")?.loseContext();
        }
      });
    };
  }, [lowEnd, contextEpoch]);

  if (webglFailed) {
    return (
      <div
        aria-hidden="true"
        data-slot="plasma-fallback"
        style={{ background: preset.fallbackCss }}
        className={className ?? "absolute inset-0 h-full w-full"}
      />
    );
  }

  return (
    // The CSS preset sits *under* the canvas: if the GPU never draws a frame
    // (or a lost context leaves the last one frozen), the visitor still sees
    // the theme's own gradient instead of a blank band.
    <div aria-hidden="true" className={className ?? "absolute inset-0"} style={{ background: preset.fallbackCss }}>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        data-slot="plasma-canvas"
        data-accent={accent}
        data-theme={light ? "light" : "dark"}
        className="absolute inset-0 block h-full w-full"
      />
    </div>
  );
});
