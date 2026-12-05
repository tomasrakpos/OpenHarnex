# Harnex — 3D wordmark site

A single-screen, immersive site where the name **HARNEX** is the whole show: six chunky
extruded letters in liquid, iridescent chrome that materialise out of a swirling galaxy of
light, and keep reacting to you afterwards.

![Harnex hero](docs/preview.jpg)

Stack: [three.js](https://threejs.org) + [Vite](https://vite.dev), plain ES modules (no framework).
It is a standalone project: nothing in the parent OpenHarnex app imports from it or is affected by it.

```bash
cd harnex-3d
npm install
npm run dev        # http://localhost:5173
npm run build      # -> dist/ (static files, relative base, host anywhere)
npm run preview    # serve dist/ on :4173
```

## What you see

1. **Intro (~5 s).** A spiral galaxy of light seen from above. The camera swoops down while the
   galaxy collapses onto the letters, which dissolve in one after another through a glowing burn
   edge, with a bloom flash at the climax. `Replay` (top right) runs it again.
2. **Liquid chrome.** Each letter is a `MeshPhysicalMaterial` (metal + thin-film iridescence) patched
   with GLSL: the surface wobbles like slow mercury, and light bars from a procedural photo-studio
   environment glide across it.
3. **Aura.** Thousands of particles are sampled on the surface of the letters and float around them.
   They flow with noise, get pushed and swirled by the cursor, and burst outwards on click.
4. **Interaction.**
   - Move the cursor: parallax, the word leans toward it, a soft light follows it.
     When nobody is steering, an ambient "autopilot" drifts the light and parallax by itself.
   - Hover a letter: it lifts toward you and its aura flares.
   - Click / tap: a shockwave rips through the metal and the particles, and the letter you hit spins a full turn.

## Responsive, accessible, resilient

- Portrait screens stack the word in two rows (`HAR` / `NEX`).
- Quality tiers (`high` / `medium` / `low`) are picked from the device; add `?quality=low|medium|high` to force one.
  Unless forced, an adaptive monitor lowers resolution, then particle count, if the frame rate stays under ~40 fps.
- `prefers-reduced-motion`: no intro, no sway or camera drift, slowed particles; hover and click still work.
- No WebGL2 (or a lost GPU context): a static CSS hero with the same wordmark and tagline.
- The page has a real `<h1>`; the canvas is `aria-hidden`.

## Project map

```
index.html            markup: canvas, loader, overlay UI, CSS fallback
src/main.js           boot, fonts, input wiring, fallbacks
src/style.css         overlay UI + fallback hero
src/ui/ui.js          connects the overlay to the scene (states, replay, cursor)
src/three/
  experience.js       renderer, camera, intro timeline, interaction, per-frame update
  letters.js          six extruded TextGeometry letters (one mesh each)
  glyph-material.js   the liquid-chrome material (onBeforeCompile patch)
  environment.js      procedural studio -> PMREM
  particles.js        surface particles, dust and the low-res nebula backdrop
  shaders/*.glsl      particle, dust and nebula shaders (+ noise.js, shared GLSL noise)
  post.js             HDR composer: bloom -> tone mapping -> grade (aberration, vignette, grain)
  glyphs.json         Syne ExtraBold outlines, baked offline
  tier.js             quality presets + WebGL2 detection
scripts/bake-glyphs.mjs   regenerates glyphs.json from @fontsource/syne
```

## Tuning

- Intro timing: `INTRO` at the top of `src/three/experience.js`.
- Brand colours: `src/three/palette.js` (violet → orchid → orange, from the OpenHarnex mark).
- Mood of the reflections: the emitters in `src/three/environment.js`.
- Glow: `BLOOM_BASE`, `NEBULA_GAIN` in `experience.js`; particle look in `particles.vert.glsl`.
- Copy: the tagline and hint live in `index.html`.
- Another typeface: drop a `.woff` path into `scripts/bake-glyphs.mjs` and run `npm run bake:glyphs`.
- Debugging: open with `?debug` to get `window.__hx` (the `Experience` instance).
  `__hx.pause(); __hx.advance(seconds); __hx.renderOnce()` fast-forwards the timeline deterministically.

## Credits

Letterforms: Syne ExtraBold. UI type: Instrument Serif, Manrope (all SIL OFL, via Fontsource).
The emblem in the header is the OpenHarnex mark from `../public/brand`.
