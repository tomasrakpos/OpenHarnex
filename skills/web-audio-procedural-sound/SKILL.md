---
name: web-audio-procedural-sound
description: Procedural retro SFX with the browser AudioContext and oscillators - jump, hit, score, game-over, clicks; zero audio files, zero 404s, gain-envelope shapes, noise via buffer, unlock-on-gesture.
license: MIT
author: OpenBeni
---

# Procedural Sound Design (Web Audio API)

## Goal

Every sound the game plays is synthesized in-code: instant availability (no assets, no 404s), tiny payload, tunable per situation (pitch, decay, waveform).

## Bootstrap (mandatory pattern)

```js
const AudioSys = (() => {
  let ctx = null, master = null, muted = false;
  function ensure() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain();
      master.gain.value = 0.35; // headroom: never clip
      master.connect(ctx.destination);
    }
    if (ctx.state === "suspended") ctx.resume(); // must follow a user gesture
    return ctx;
  }
  // Autoplay policy: create/resume ONLY inside a gesture handler.
  window.addEventListener("pointerdown", ensure, { once: true });
  window.addEventListener("keydown", ensure, { once: true });
  return { ensure, toggleMute() { muted = !muted; if (master) master.gain.value = muted ? 0 : 0.35; return muted; } };
})();
```

- Unlock the context on the first `pointerdown`/`keydown`; never attempt audio before a gesture.
- One shared context + one master gain; each SFX = short-lived nodes (Oscillator + Gain) garbage-collected after `stop()`.
- Master volume ~0.3–0.4 leaves headroom for overlapping effects.

## Envelope recipe (all one-shots)

```js
function blip({ type = "square", from = 440, to = 220, dur = 0.12, gain = 0.5, attack = 0.005 }) {
  const ctx = AudioSys.ensure(); if (!ctx) return;
  const t = ctx.currentTime;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(from, t);
  o.frequency.exponentialRampToValueAtTime(Math.max(1, to), t + dur); // exponential never hits 0
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(ctx.destination) /* or master */;
  o.start(t); o.stop(t + dur + 0.02);
}
```

- Use `exponentialRampToValueAtTime` (not linear) for natural decay; never glide to absolute 0 Hz/gain.
- `setTargetAtTime` for smooth, click-free fades on longer pads.

## Canonical SFX palette

| Effect | Waveform | Frequency path | Dur | Note |
| --- | --- | --- | --- | --- |
| Jump | square | 300 → 560 (rising) | 0.12s | tiny up-chirp |
| Coin / score | sine | 880 → 1320, then 1760 blip | 0.08s ×2 | two-note ding |
| Hit / hurt | sawtooth | 220 → 60 | 0.18s | falling harsh buzz + noise burst |
| Explosion | noise buffer | lowpass 800→100 | 0.4s | white-noise buffer through decaying lowpass |
| Game over | triangle | 392 → 311 → 233 | 0.5s | three descending steps |
| Button click | square | 1400 flat | 0.03s | ultra-short tick |
| Level up | sine | 523→659→784→1046 | 0.35s | arpeggio, 70ms steps |
| Laser | sawtooth | 1200 → 200 | 0.09s | fast zap |

Noise: pre-render a 0.5s white-noise `AudioBuffer` once; reuse via `BufferSource` + `BiquadFilter(type="lowpass")` with decaying `frequency`.

## Hygiene

- `muted` toggle persisted (`localStorage`), visible in UI, honors `prefers-reduced-motion`-like stillness preferences? (Audio is separate: add a settings toggle.)
- Throttle repeats: identical SFX retriggers within 30ms are skipped (prevents machine-gun clipping in collision storms).
- Never block the main thread: all synthesis is async; no `while` waiting on audio.
- Test on device: iOS requires the gesture unlock; Safari accepts `webkitAudioContext`.

## Self-check before final answer

- [ ] No `<audio>` tags, no asset URLs, zero fetches.
- [ ] Context unlocks on first gesture; no console warnings about autoplay.
- [ ] All ramps exponential/smooth; nothing clicks or pops.
- [ ] Mute toggle works and persists.
