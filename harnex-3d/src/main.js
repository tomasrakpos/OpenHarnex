import '@fontsource/syne/latin-800.css';
import '@fontsource/instrument-serif/latin-400.css';
import '@fontsource/instrument-serif/latin-400-italic.css';
import '@fontsource-variable/manrope/wght.css';
import './style.css';
import { Experience } from './three/experience.js';
import { detectTier, supportsWebGL2 } from './three/tier.js';
import { initUI } from './ui/ui.js';

const root = document.documentElement;
const params = new URLSearchParams(location.search);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches && !params.has('motion');

/** Static, CSS-only hero for browsers without WebGL2 (or after a GPU context loss). */
function fallback(reason) {
  console.warn('[hx] static hero:', reason);
  root.classList.add('no-webgl', 'is-ready', 'is-intro-done');
}

async function boot() {
  if (!supportsWebGL2()) return fallback('WebGL2 is not available');

  const canvas = document.getElementById('gl');
  const xp = new Experience({ canvas, tier: detectTier(), reducedMotion });
  if (params.has('debug')) window.__hx = xp;

  // Reveal the UI only once its fonts are in (never wait more than a moment for them).
  const fontsReady = Promise.race([
    Promise.all([
      document.fonts.load('800 1em Syne'),
      document.fonts.load('400 1em "Instrument Serif"'),
      document.fonts.load('italic 400 1em "Instrument Serif"'),
      document.fonts.load('600 1em "Manrope Variable"'),
    ]),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]).catch(() => {});

  try {
    await Promise.all([xp.init(), fontsReady]);
  } catch (err) {
    console.error(err);
    return fallback(String(err?.message || err));
  }

  initUI(xp);

  let resizeRaf = 0;
  addEventListener('resize', () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => xp.resize(innerWidth, innerHeight));
  });
  addEventListener('pointermove', (e) => xp.setPointer(e.clientX, e.clientY, e.pointerType));
  addEventListener('pointerdown', (e) => {
    if (e.target.closest('a, button')) return; // UI controls are not part of the scene
    xp.pointerDown(e.clientX, e.clientY, e.pointerType);
  });
  const lift = (e) => e.pointerType === 'touch' && xp.releasePointer(1);
  addEventListener('pointerup', lift);
  addEventListener('pointercancel', lift);
  root.addEventListener('pointerleave', () => xp.releasePointer());

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    xp.pause();
    fallback('GPU context lost');
  });

  xp.start();
  console.log(`[hx] booted, tier=${xp.tier.name}${reducedMotion ? ', reduced motion' : ''}`);
}

boot();
