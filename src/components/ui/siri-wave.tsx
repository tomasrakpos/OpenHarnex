// Siri-style voice waveform — a single fullscreen triangle driving a GLSL
// fragment shader (no external WebGL library), adapted from the provided
// `siri-wave` component for the SkyHarness bar:
//
// - Colour is restricted to THREE colours (orange / violet / white-or-ink,
//   passed as uniforms) instead of the original rainbow spectrum.
// - The wave is driven by a REAL microphone level: pass `levelRef`
//   (0..1, updated by the caller's analyser loop) — speaking raises the
//   amplitude/intensity/speed, silence calms it back to a gentle line.
// - The canvas fills its parent box (wide + short pill-friendly), and the
//   wave frequency adapts to the aspect ratio so it keeps ~2 humps at any
//   width. Renders with alpha (transparent outside the wave) over glass.
import * as React from "react";
import { cn } from "@/lib/utils";

const VERTEX_SHADER = `attribute vec2 aPos; void main(){ gl_Position=vec4(aPos,0.0,1.0); }`;

const WAVE_SHADER = `precision highp float;
uniform vec2 iResolution;
uniform float iTime;
uniform float uLevel;
uniform float uFreq;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uColorC;
const float PI = 3.14159265359;
const float AMPLITUDE   = 0.32;
const float ABER_FREQ   = 1.0;
const float SPEED       = 2.4;
const float WAVE_SCALE  = 0.6;
const float ABERRATION  = 2.6;
const float THICKNESS   = 3.0;
const float INTENSITY   = 2.;
const float FALLOFF     = 1.7;
const float BAND_FILL   = 30000.0;
const float BAND_THICK  = 0.08;
const float SOFTNESS    = 2.5;
const float LOW_AMP     = 6.0;
const float LOW_INT     = 1.5;
const float MID_ABAMP   = 0.05;
const float MID_SOFT    = 0.4;
const float HIGH_ABAMP  = 0.06;

/* Only three colours: orange, violet, and white (or ink on light glass). */
vec3 palette(int s){
    if (s == 0) return uColorA;
    if (s == 1) return uColorB;
    if (s == 2) return uColorC;
    return mix(uColorA, uColorB, 0.55);
}

void mainImage(out vec4 fragColor, in vec2 fragCoord){
    vec2 R = iResolution.xy;
    float aspect = R.x / max(R.y, 1.0);
    vec2 p = (fragCoord + 0.5) * 2.0 / R - 1.0;
    p.x *= aspect;
    float yScreen = p.y;
    p /= max(WAVE_SCALE, 0.1);

    float lvl = clamp(uLevel, 0.0, 1.0);
    float t = iTime;
    float low  = clamp(0.45 + 0.45*sin(t*0.8)*sin(t*0.37+1.0), 0.0, 1.0);
    float mid  = clamp(0.40 + 0.40*sin(t*1.7+2.0)*sin(t*0.53), 0.0, 1.0);
    float high = clamp(0.30 + 0.30*sin(t*2.9+4.0)*sin(t*0.71+2.0), 0.0, 1.0);
    /* Speaking lifts every band; silence leaves a calm, thin line. */
    float lift = mix(0.30, 1.25, lvl);

    float drift = mod(t, 20.0*PI) * SPEED * mix(0.55, 1.35, lvl);

    float xN  = p.x / max(aspect, 1.0);
    float env = cos(PI*0.5 * min(abs(0.9*xN), 1.0));
    env *= env;

    float A1 = (AMPLITUDE * lift + 0.01*low*LOW_AMP) * mix(0.55, 1.0, lvl);
    float A2 = A1 + (mid*MID_ABAMP + high*HIGH_ABAMP) * lift;
    float AB = ABERRATION * mix(0.55, 1.0, lvl);
    float th = mix(0.01*THICKNESS, 0.01*THICKNESS*1.6, lvl);
    float inten = mix(0.01*(INTENSITY + low*LOW_INT), 0.01*(INTENSITY + low*LOW_INT)*1.7, lvl);
    float soft = 0.01*(SOFTNESS + mid*MID_SOFT);

    float bandFillTh = max(BAND_THICK, 1e-4);
    float bandAmt = 1e-4 * BAND_FILL * inten * mix(0.25, 1.0, lvl);
    float freq = uFreq;
    float yMain = A1 * env * sin(p.x*freq + drift);
    vec3 num = vec3(0.0), den = vec3(0.0);
    for(int s = 0; s < 4; s++){
        vec3 hue = palette(s);
        den += hue;
        float ab = mix(-AB, AB, float(s)/3.0);
        float yL = A2 * env * sin(p.x*freq*ABER_FREQ + drift + ab);
        float d = abs(p.y - yL);
        float line = inten / (sqrt(d*d + soft*soft) + th);
        float lo = min(yMain, yL), hi = max(yMain, yL);
        float dBand = max(0.0, max(p.y - hi, lo - p.y));
        float band = bandAmt / (dBand + bandFillTh);
        num += hue * (line + band);
    }
    float dM = abs(p.y - yMain);
    vec3 mainCol = mix(uColorA, uColorB, 0.5);
    num += 0.5 * inten * 1.6 / (sqrt(dM*dM + soft*soft) + th) * mainCol;
    den += mainCol;

    vec3 col = num / den;

    col = pow(max(col, 0.0), vec3(1.5));
    float emT = clamp((abs(yScreen) - 1.0) / (-0.4), 0.0, 1.0);
    float em  = emT*emT*(3.0 - 2.0*emT);
    float gauss = exp(-pow(xN*FALLOFF, 2.0));
    col *= mix(1.0, em*gauss, 1.0);
    /* Transparent outside the wave so it sits directly on the glass. */
    float alpha = clamp(max(col.r, max(col.g, col.b)) * 1.6, 0.0, 1.0);
    fragColor = vec4(col, alpha);
}
void main(){ mainImage(gl_FragColor, gl_FragCoord.xy); }`;

export interface SiriWaveProps extends Omit<React.HTMLAttributes<HTMLCanvasElement>, "children"> {
  /** Live mic level 0..1 (smoothed internally). When omitted, a gentle
   * idle drift plays. */
  levelRef?: React.MutableRefObject<number>;
  /** Pause the render loop (e.g. while the bar is hidden behind a panel). */
  active?: boolean;
  /** The three wave colours: orange, violet, white (dark glass) or ink (light). */
  colorA?: [number, number, number];
  colorB?: [number, number, number];
  colorC?: [number, number, number];
  /** Internal render resolution multiplier (lower = cheaper/blurrier). */
  renderScale?: number;
}

export function SiriWave({
  levelRef,
  active = true,
  colorA = [1.0, 0.52, 0.08],
  colorB = [0.58, 0.35, 1.0],
  colorC = [1.0, 1.0, 1.0],
  renderScale = 1,
  className,
  style,
  ...props
}: SiriWaveProps) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const colorsRef = React.useRef({ colorA, colorB, colorC });
  colorsRef.current = { colorA, colorB, colorC };
  const levelSourceRef = React.useRef(levelRef);
  levelSourceRef.current = levelRef;

  React.useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas || !canvas.parentElement) return;
    const gl = canvas.getContext("webgl", { alpha: true, antialias: true });
    if (!gl) return;

    const compile = (type: number, src: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(log ?? "shader compile error");
      }
      return shader;
    };

    let program: WebGLProgram | null = null;
    let buffer: WebGLBuffer | null = null;
    let vs: WebGLShader | null = null;
    let fs: WebGLShader | null = null;
    try {
      program = gl.createProgram()!;
      vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER);
      fs = compile(gl.FRAGMENT_SHADER, WAVE_SHADER);
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      gl.useProgram(program);

      buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const aPos = gl.getAttribLocation(program, "aPos");
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    } catch {
      return () => undefined;
    }

    const uResolution = gl.getUniformLocation(program, "iResolution");
    const uTime = gl.getUniformLocation(program, "iTime");
    const uLevel = gl.getUniformLocation(program, "uLevel");
    const uFreq = gl.getUniformLocation(program, "uFreq");
    const uColorA = gl.getUniformLocation(program, "uColorA");
    const uColorB = gl.getUniformLocation(program, "uColorB");
    const uColorC = gl.getUniformLocation(program, "uColorC");

    const parent = canvas.parentElement;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let cssW = 0;
    let cssH = 0;
    const resize = () => {
      cssW = Math.max(1, parent.clientWidth);
      cssH = Math.max(1, parent.clientHeight);
      canvas.width = Math.max(1, Math.round(cssW * dpr * renderScale));
      canvas.height = Math.max(1, Math.round(cssH * dpr * renderScale));
    };
    resize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(parent);

    const reduced =
      typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    let raf = 0;
    let smoothLevel = 0.06;
    const frame = () => {
      const t = (performance.now() - start) / 1000;
      const target = levelSourceRef.current?.current ?? 0.06;
      const capped = reduced ? Math.min(target, 0.14) : target;
      smoothLevel += (capped - smoothLevel) * 0.18;
      const w = Math.max(1, canvas.width);
      const h = Math.max(1, canvas.height);
      const aspect = w / h;
      /* ~2.2 visible humps at any width: cycles = (2*aspect/WAVE_SCALE)*freq/2π */
      const freq = Math.min(1.1, Math.max(0.08, (2.2 * Math.PI * 0.6) / Math.max(1, aspect)));
      const c = colorsRef.current;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(uResolution, w, h);
      gl.uniform1f(uTime, t);
      gl.uniform1f(uLevel, smoothLevel);
      gl.uniform1f(uFreq, freq);
      gl.uniform3f(uColorA, c.colorA[0], c.colorA[1], c.colorA[2]);
      gl.uniform3f(uColorB, c.colorB[0], c.colorB[1], c.colorB[2]);
      gl.uniform3f(uColorC, c.colorC[0], c.colorC[1], c.colorC[2]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      raf = requestAnimationFrame(frame);
    };
    frame();

    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      if (program) gl.deleteProgram(program);
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      if (buffer) gl.deleteBuffer(buffer);
    };
  }, [active, renderScale]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={cn("block h-full w-full", className)}
      style={style}
      {...props}
    />
  );
}

export default SiriWave;
