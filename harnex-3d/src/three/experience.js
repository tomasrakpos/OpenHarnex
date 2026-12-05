import {
  ACESFilmicToneMapping,
  Color,
  Euler,
  PerspectiveCamera,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
} from 'three';
import { createStudioEnvironment } from './environment.js';
import { createLetters } from './letters.js';
import { createDust, createLetterParticles, createNebula } from './particles.js';
import { BRAND } from './palette.js';
import { createPipeline } from './post.js';
import { clamp, damp, easeInOutCubic, invLerp, lerp, smoothstep } from './utils.js';

const MAX_PULSES = 4;
const TAU = Math.PI * 2;
const BLOOM_BASE = 0.5;
const NEBULA_GAIN = 0.075; // the nebula is atmosphere: it must stay far below the letters

/**
 * Intro timeline (seconds): a spiral galaxy of light collapses into the six
 * letters, which materialise one after another through a burning dissolve while
 * the camera swoops down from above.
 */
const INTRO = {
  galaxyIn: 1.2, // particles fade in
  assemble: [0.9, 4.1], // galaxy -> letters
  reveal: 2.6, // first letter starts to materialise
  stagger: 0.17,
  revealDur: 1.35,
  cam: 4.9, // camera swoop
  flash: 3.9, // moment of the bloom flash
  total: 5.2,
};

/**
 * The whole WebGL scene: renderer, camera, letters, particles, post-processing
 * and the per-frame update. UI code talks to it through a few methods only
 * (`setPointer`, `pointerDown`, `replay`, `on`, ...).
 *
 * Events: 'ready' (first frame drawn), 'introstart', 'introend', 'hover'(index|-1), 'click'(index|-1)
 */
export class Experience {
  constructor({ canvas, tier, reducedMotion = false }) {
    this.canvas = canvas;
    this.tier = tier;
    this.reducedMotion = reducedMotion;

    this.time = 0; // seconds of simulated time
    this.vt = 0; // "visual" time: slowed down for reduced motion
    this.introT = 0;
    this.introActive = false;
    this.kick = 0; // short bloom kick after a click
    this.dprCap = tier.dpr;
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, this.dprCap);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.stacked = false;
    this.budget = 1; // fraction of particles drawn (adaptive quality)

    this.pointer = {
      x: 0,
      y: 0,
      sx: 0,
      sy: 0,
      power: 0,
      lastMove: -100,
      type: 'mouse',
      world: new Vector3(0, 0, 0.6),
    };
    this.pulses = Array.from({ length: MAX_PULSES }, () => ({ start: -100, origin: new Vector3() }));
    this.pulseCursor = 0;

    this._raycaster = new Raycaster();
    this._ndc = new Vector2();
    this.hovered = -1;
    this._lastHitT = -100;
    this._holdIndex = -1;
    this._holdUntil = -1;
    this._perf = { ema: 1 / 60, slow: 0 };
    this._running = false;
    this.listeners = {};
  }

  /* ----------------------------------------------------------------- events */

  on(name, fn) {
    (this.listeners[name] ||= new Set()).add(fn);
    return () => this.listeners[name].delete(fn);
  }

  emit(name, ...args) {
    this.listeners[name]?.forEach((fn) => fn(...args));
  }

  /* ------------------------------------------------------------------- init */

  async init() {
    const { canvas, tier } = this;

    const renderer = new WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    renderer.setPixelRatio(this.pixelRatio);
    renderer.setSize(this.width, this.height, false);
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    this.renderer = renderer;

    const scene = new Scene();
    this.scene = scene; // scene.background is the nebula texture (set below)

    const camera = new PerspectiveCamera(32, this.width / this.height, 0.1, 220);
    camera.position.set(0, 0.7, 11);
    this.camera = camera;

    // image based lighting
    scene.environment = createStudioEnvironment(renderer);
    scene.environmentIntensity = 1.3;
    scene.environmentRotation = new Euler(0, 0, 0);

    // uniforms shared by every letter material
    this.shared = {
      uTime: { value: 0 },
      uPulses: { value: Array.from({ length: MAX_PULSES }, () => new Vector4(0, 0, 0, -1)) },
      uSweep: { value: -20 },
      uSweepAmp: { value: 1 },
      uCursor: { value: new Vector3(0, 0, 2) },
      uCursorPower: { value: 0 },
    };

    // uniforms shared by the particle systems and the nebula
    this.fx = {
      uTime: this.shared.uTime,
      uPulses: this.shared.uPulses,
      uScale: { value: 1 },
      uInk: { value: new Color('#06040d') },
      uColA: { value: new Color(BRAND.violet) },
      uColB: { value: new Color(BRAND.orange) },
      uColC: { value: new Color(BRAND.magenta) },
      uNebA: { value: new Color('#4a22c8') },
      uNebB: { value: new Color('#c2392f') },
      uNebC: { value: new Color('#2b2aa8') },
    };

    // letters
    this.word = createLetters(this.shared);
    scene.add(this.word.group);
    this.homesRow = this.word.layout(false);
    this.homesStack = this.word.layout(true);
    for (const L of this.word.letters) {
      Object.assign(L, {
        pos: new Vector3(),
        placed: false,
        reveal: 0,
        hover: 0,
        hoverTarget: 0,
        spinAngle: 0,
        spinTarget: 0,
        spinVel: 0,
      });
    }
    this.meshes = this.word.letters.map((l) => l.mesh);

    // backdrop + particles
    this.nebula = createNebula(this.fx, tier.nebulaOctaves);
    scene.background = this.nebula.texture; // painted into a low-res target each frame, see render()
    this.dust = createDust(tier.dust, this.fx);
    scene.add(this.dust.points);
    this.particles = createLetterParticles(this.word.letters, tier.particles, this.fx);
    scene.add(this.particles.points);

    this.pipeline = createPipeline(renderer, scene, camera, tier, this.width, this.height, this.pixelRatio);
    this.resize(this.width, this.height);

    // Compile every program before the first frame (non-blocking where the browser
    // supports parallel shader compilation); never wait forever.
    await Promise.race([
      Promise.all([renderer.compileAsync(scene, camera), renderer.compileAsync(this.nebula.scene, camera)]),
      new Promise((resolve) => setTimeout(resolve, 6000)),
    ]);

    this.skipIntro(true);
    this.update(0);
    this.render(); // first frame also warms up the post-processing programs
    this.introT = 0;
    this.update(0);
    this.render();
    this.emit('ready');
  }

  /* ----------------------------------------------------------------- layout */

  /** Camera distance that frames the wordmark with comfortable margins. */
  fitDistance() {
    const vFov = (this.camera.fov * Math.PI) / 180;
    const aspect = this.width / this.height;
    const contentW = this.stacked ? this.word.stackWidth : this.word.rowWidth;
    const contentH = this.stacked ? this.word.capHeight * 2 + 1.24 : this.word.capHeight;
    const fillW = this.stacked ? 0.9 : 0.74;
    const fillH = 0.5;
    const dW = contentW / fillW / (2 * Math.tan(vFov / 2) * aspect);
    const dH = contentH / fillH / (2 * Math.tan(vFov / 2));
    return Math.max(dW, dH);
  }

  resize(width, height) {
    this.width = width;
    this.height = height;
    const aspect = width / height;
    this.stacked = aspect < 0.82;
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, this.dprCap);

    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.pipeline.resize(width, height, this.pixelRatio);
    this.nebula.resize(width, height, this.pixelRatio);
    this.baseDistance = this.fitDistance();
    this.fx.uScale.value = (height * this.pixelRatio) / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
  }

  /* ------------------------------------------------------------------ intro */

  replay() {
    this.introT = 0;
    this.introActive = true;
    for (const L of this.word.letters) L.spinTarget = L.spinAngle = L.spinVel = 0;
    this.emit('introstart');
  }

  skipIntro(silent = false) {
    this.introT = INTRO.total;
    const was = this.introActive;
    this.introActive = false;
    if (was && !silent) this.emit('introend');
  }

  /* ------------------------------------------------------------ interaction */

  /** Pointer position in CSS pixels. `type` is 'mouse' | 'pen' | 'touch'. */
  setPointer(clientX, clientY, type = 'mouse') {
    const p = this.pointer;
    p.x = (clientX / this.width) * 2 - 1;
    p.y = -((clientY / this.height) * 2 - 1);
    p.type = type;
    p.lastMove = this.time;
  }

  /** The pointer left the page (or a touch ended): fall back to the ambient autopilot. */
  releasePointer(delay = 0) {
    this.pointer.lastMove = Math.min(this.pointer.lastMove, this.time - 3 + delay);
  }

  worldPointOnPlane(ndcX, ndcY, planeZ = 0.6, out = new Vector3()) {
    this._ndc.set(ndcX, ndcY);
    this._raycaster.setFromCamera(this._ndc, this.camera);
    const { origin, direction } = this._raycaster.ray;
    const t = (planeZ - origin.z) / direction.z;
    return out.copy(origin).addScaledVector(direction, t);
  }

  /** Index of the letter under the pointer, or -1. */
  pick() {
    const p = this.pointer;
    this._ndc.set(p.x, p.y);
    this._raycaster.setFromCamera(this._ndc, this.camera);
    const hits = this._raycaster.intersectObjects(this.meshes, false);
    for (const h of hits) {
      const i = h.object.userData.index;
      if (this.word.letters[i].reveal > 0.85) return i;
    }
    return -1;
  }

  pulse(clientX, clientY) {
    const ndcX = (clientX / this.width) * 2 - 1;
    const ndcY = -((clientY / this.height) * 2 - 1);
    const p = this.pulses[this.pulseCursor];
    this.pulseCursor = (this.pulseCursor + 1) % MAX_PULSES;
    this.worldPointOnPlane(ndcX, ndcY, 0.2, p.origin);
    p.start = this.time;
  }

  /** Click / tap: ripple through the metal, bloom kick, and a letter does a full turn. */
  pointerDown(clientX, clientY, type = 'mouse') {
    this.setPointer(clientX, clientY, type);
    this.pulse(clientX, clientY);
    this.kick = 1;
    const hit = this.pick();
    if (hit >= 0) {
      this.word.letters[hit].spinTarget += TAU;
      if (type === 'touch') {
        this._holdIndex = hit;
        this._holdUntil = this.time + 0.9;
      }
    }
    this.emit('click', hit);
  }

  _updateHover() {
    const t = this.time;
    const ptr = this.pointer;
    let hit = -1;
    if (t < this._holdUntil) hit = this._holdIndex;
    else if (ptr.type !== 'touch' && t - ptr.lastMove < 3 && this.introT > INTRO.reveal) hit = this.pick();

    if (hit >= 0) this._lastHitT = t;
    else if (this.hovered >= 0 && t - this._lastHitT < 0.12) hit = this.hovered; // grace: the letter moves away under the cursor

    if (hit !== this.hovered) {
      this.hovered = hit;
      this.emit('hover', hit);
    }
    this.word.letters.forEach((L, i) => (L.hoverTarget = i === hit ? 1 : 0));
  }

  /* ------------------------------------------------------------------ frame */

  update(dt) {
    const motion = this.reducedMotion ? 0 : 1;
    this.time += dt;
    this.vt += dt * (this.reducedMotion ? 0.12 : 1);
    const t = this.time;
    const vt = this.vt;
    const ptr = this.pointer;
    const letters = this.word.letters;

    // ---- intro clock
    if (this.introActive) {
      this.introT += dt;
      if (this.introT >= INTRO.total) {
        this.introT = INTRO.total;
        this.introActive = false;
        this.emit('introend');
      }
    }
    const it = this.introT;
    const camE = easeInOutCubic(invLerp(0.4, INTRO.cam, it));
    const assemble = invLerp(INTRO.assemble[0], INTRO.assemble[1], it);
    const galaxyIn = smoothstep(0, INTRO.galaxyIn, it);
    const flash = Math.exp(-(((it - INTRO.flash) / 0.35) ** 2));

    // ---- pointer: the real one, or a slow ambient "autopilot" when nobody is steering
    const idle = t - ptr.lastMove > 3;
    const auto = idle && !this.reducedMotion;
    const tx = auto ? Math.sin(vt * 0.37) * 0.55 : ptr.x;
    const ty = auto ? Math.cos(vt * 0.29 + 1) * 0.28 : ptr.y;
    ptr.sx = damp(ptr.sx, tx, 3.2, dt);
    ptr.sy = damp(ptr.sy, ty, 3.2, dt);
    ptr.power = damp(ptr.power, idle ? (this.reducedMotion ? 0 : 0.55) : 1, 2.5, dt);
    this.worldPointOnPlane(ptr.sx, ptr.sy, 0.6, ptr.world);

    this._updateHover();

    // ---- letters
    const homes = this.stacked ? this.homesStack : this.homesRow;
    for (let i = 0; i < letters.length; i++) {
      const L = letters[i];
      const home = homes[i];
      if (!L.placed) {
        L.pos.copy(home);
        L.placed = true;
      } else {
        L.pos.x = damp(L.pos.x, home.x, 6, dt);
        L.pos.y = damp(L.pos.y, home.y, 6, dt);
      }

      const r0 = INTRO.reveal + i * INTRO.stagger;
      const rv = easeInOutCubic(invLerp(r0, r0 + INTRO.revealDur, it));
      L.reveal = rv;
      L.material.userData.hx.uReveal.value = rv;
      const settle = 1 - rv;

      L.hover = damp(L.hover, L.hoverTarget, 9, dt);
      L.material.userData.hx.uHover.value = L.hover;

      // click spin: an under-damped spring, so the letter overshoots and settles
      L.spinVel += (L.spinTarget - L.spinAngle) * 34 * dt;
      L.spinVel *= Math.exp(-8.2 * dt);
      L.spinAngle += L.spinVel * dt;
      if (Math.abs(L.spinTarget - L.spinAngle) < 1e-3 && Math.abs(L.spinVel) < 1e-3 && L.spinTarget >= TAU) {
        L.spinTarget -= TAU;
        L.spinAngle -= TAU;
      }

      const ph = i * 0.9;
      L.mesh.position.set(
        L.pos.x,
        L.pos.y + Math.sin(vt * 0.7 + ph) * 0.03 * motion,
        L.pos.z + L.hover * 0.5 - settle * 1.4,
      );
      L.mesh.rotation.set(
        -L.hover * 0.1 + Math.sin(vt * 0.5 + ph) * 0.015 * motion,
        L.spinAngle + settle * (i % 2 ? 0.7 : -0.7),
        Math.sin(vt * 0.6 + ph) * 0.01 * motion,
      );
      L.mesh.scale.setScalar(1 + L.hover * 0.05 - settle * 0.06);
    }

    // the whole word leans toward the cursor
    const g = this.word.group;
    const tiltAmt = this.reducedMotion ? 0.3 : 1;
    g.rotation.y = Math.sin(vt * 0.45) * 0.2 * motion - 0.05 + ptr.sx * 0.2 * tiltAmt;
    g.rotation.x = 0.07 - ptr.sy * 0.1 * tiltAmt;
    g.updateMatrixWorld(true);

    // ---- camera: intro swoop + slow breathing + cursor parallax
    const swing = 1 - camE;
    const d = this.baseDistance * (1 + swing * 1.35);
    const az = -swing * 1.05;
    const el = swing * 0.95;
    const ox = ptr.sx * 0.5 + Math.sin(vt * 0.21) * 0.18 * motion;
    const oy = 0.7 + ptr.sy * 0.28 + Math.cos(vt * 0.17) * 0.1 * motion;
    this.camera.position.set(
      Math.sin(az) * Math.cos(el) * d + ox,
      Math.sin(el) * d + oy,
      Math.cos(az) * Math.cos(el) * d,
    );
    // landscape: sit the word a little above the middle, so word + tagline read as one composition
    this.camera.lookAt(0, this.stacked ? 0 : -0.2, 0);
    this.camera.rotateZ(swing * swing * 0.2);

    // environment drifts, so highlights glide over the metal even at rest
    this.scene.environmentRotation.y = vt * 0.035 + ptr.sx * 0.5;
    this.scene.environmentRotation.x = ptr.sy * 0.12;

    // cursor glow (hand-made light, see glyph-material.js)
    this.shared.uCursor.value.set(ptr.world.x, ptr.world.y, 1.6);
    this.shared.uCursorPower.value = ptr.power * smoothstep(INTRO.reveal, INTRO.reveal + 1.8, it);

    // periodic shine (waits until the letters exist)
    const cycle = (t - INTRO.total) % 8;
    const shineOn = it >= INTRO.total && cycle >= 0 && cycle < 2.6;
    this.shared.uSweep.value = lerp(-9, 9, easeInOutCubic(clamp(cycle / 2.6)));
    this.shared.uSweepAmp.value = shineOn ? 1 : 0;

    // pulses
    const u = this.shared.uPulses.value;
    for (let i = 0; i < MAX_PULSES; i++) {
      const p = this.pulses[i];
      const age = t - p.start;
      if (age < 0 || age > 4.5) u[i].set(0, 0, 0, -1);
      else u[i].set(p.origin.x, p.origin.y, p.origin.z, age);
    }
    this.shared.uTime.value = vt;

    // ---- particles, dust, nebula
    const P = this.particles.uniforms;
    P.uAssemble.value = assemble;
    P.uIntensity.value = 0.55 * galaxyIn * this.particles.norm;
    P.uPointer.value.copy(ptr.world);
    P.uPointerPower.value = ptr.power;
    for (let i = 0; i < letters.length; i++) {
      P.uLetterM.value[i].copy(letters[i].mesh.matrixWorld);
      P.uHoverAmt.value[i] = letters[i].hover;
    }
    this.nebula.mesh.position.copy(this.camera.position);
    this.nebula.uniforms.uPointer.value.set(ptr.sx, ptr.sy);
    this.nebula.uniforms.uGain.value = smoothstep(0, 2.4, it) * NEBULA_GAIN;

    // ---- post
    this.kick = damp(this.kick, 0, 3.5, dt);
    this.pipeline.bloom.strength = BLOOM_BASE + flash * 0.55 + this.kick * 0.3;
    this.pipeline.grade.uniforms.uFlash.value = flash * 0.28 + this.kick * 0.05;
    this.pipeline.grade.uniforms.uTime.value = t;
  }

  render() {
    const r = this.renderer;
    r.setRenderTarget(this.nebula.target);
    r.render(this.nebula.scene, this.camera);
    r.setRenderTarget(null);
    this.pipeline.composer.render();
  }

  start() {
    if (this._running) return;
    this._running = true;
    if (this.reducedMotion) {
      this.skipIntro(true);
      this.emit('introend');
    } else {
      this.replay();
    }
    let last = performance.now();
    this.renderer.setAnimationLoop((now) => {
      const raw = (now - last) / 1000;
      last = now;
      this.update(Math.min(raw, 0.1));
      this.render();
      this._monitor(raw);
    });
  }

  /* -------------------------------------------------------- adaptive quality */

  // If the device cannot hold ~40 fps, trade resolution first, then particle count.
  _monitor(dt) {
    if (this.tier.forced || this.time < 6 || dt > 0.5) return;
    const m = this._perf;
    m.ema = lerp(m.ema, dt, 0.06);
    if (m.ema > 1 / 40) m.slow += dt;
    else m.slow = Math.max(0, m.slow - dt);
    if (m.slow > 2) {
      m.slow = 0;
      m.ema = 1 / 60;
      this.degrade();
    }
  }

  degrade() {
    if (this.pixelRatio > 1.01) {
      this.dprCap = Math.max(1, this.pixelRatio - 0.5);
      this.resize(this.width, this.height);
    } else if (this.budget > 0.4) {
      this.budget *= 0.7;
      this.particles.points.geometry.setDrawRange(0, Math.floor(this.particles.count * this.budget));
    }
  }

  /* ------------------------------------------------------ debug / testing */
  // Used by the automated screenshots (`?debug`): freeze the loop, fast-forward the
  // simulation in fixed steps (no rendering), then draw exactly one frame.
  pause() {
    this.renderer.setAnimationLoop(null);
    this._running = false;
  }

  advance(seconds, step = 1 / 30) {
    const n = Math.max(1, Math.round(seconds / step));
    for (let i = 0; i < n; i++) this.update(seconds / n);
  }

  renderOnce() {
    this.render();
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    this.renderer.dispose();
  }
}
