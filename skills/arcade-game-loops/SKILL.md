---
name: arcade-game-loops
description: Standard 60 FPS requestAnimationFrame loop with delta-time, dual keyboard (WASD/arrows) + touch D-Pad controls, localStorage high-score persistence, pause/resume modal, instant replay, game-state machine.
license: MIT
author: OpenBeni
---

# Arcade Game Loops (2D, browser)

## Goal

Rock-solid 2D arcade architecture: deterministic-feeling loop, honest delta-time integration, complete lifecycle (menu → playing → paused → game over → replay), mobile playability via touch.

## The loop (canonical pattern)

```js
const state = { last: 0, acc: 0, running: false, paused: false };
const STEP = 1000 / 60; // fixed timestep for physics determinism

function frame(now) {
  requestAnimationFrame(frame);
  if (!state.running) return;
  if (state.paused) { state.last = now; return; }
  let dt = now - state.last;
  state.last = now;
  dt = Math.min(dt, 100); // clamp: tab-switch must not teleport entities
  state.acc += dt;
  while (state.acc >= STEP) { update(STEP / 1000); state.acc -= STEP; }
  render(state.acc / STEP); // interpolation alpha
}
requestAnimationFrame(frame);
```

- Clamp huge `dt` (tab hidden) to ~100ms; never let physics explode.
- Fixed timestep + accumulator for logic; render every rAF. Variable-only `dt` is acceptable for trivial games but never for collisions.
- One `if (document.hidden)` pause hook (Page Visibility API) — auto-pause when the tab hides, never keep physics running headless.

## Input — dual control contract

1. **Keyboard:** maintain a `keys` Set with `keydown`/`keyup` listeners; prevent default for arrows/space to stop page scroll. Normalize both `e.code` (`KeyW`, `ArrowUp`) and Persian/Arabic keyboard layouts via `e.code`, not `e.key`.
2. **Touch D-Pad:** render `<button>` overlays (pointerdown/pointerup/pointerleave/pointercancel) sized ≥ 56px, `touch-action: none`, positioned with safe-area insets. Jump/action on the right, D-pad left. Buttons must call `e.preventDefault()` and work with multi-touch (track active pointers in a Set, not booleans).
3. Same logical intents (`left`, `right`, `up`, `down`, `action`) feed one input abstraction whichever source.

## Lifecycle states (required)

- `menu` → `playing` → `paused` ⇄ `playing` → `gameover` → (replay) → `playing`.
- **Pause/resume**: `Esc`/`P` keyboard + on-screen pause button; modal with Resume/Restart/Quit-to-menu; dims the field, stops the loop timer (`state.paused = true`) — never "pause" by just freezing render.
- **Game over**: overlay with score, best score, "instant replay" button (same arena, zero reload) + back-to-menu.
- **Autopause on visibilitychange** to hidden, and on `window.blur`.

## Persistence

- High score: `localStorage["<gameId>:highScore"] = String(best)` — wrap in try/catch (private mode), key namespaced per game. Also persist settings (mute, difficulty) and last-played level.
- Never persist run state mid-pool unless the game is explicitly turn-based/saveable; arcade guarantees instant replay instead.

## Game feel essentials

- Fixed camera shake API (`shake(trauma)` decaying quadratically), hit-flash via 100ms tint, squash/stretch on landing, particle bursts capped (< 120 alive), score popups that float up and fade.
- Difficulty ramp: spawn interval / speed multiplier on a timer, not on score alone (players plateau differently).

## Performance

- Cap devicePixelRatio at 2; `ctx.imageSmoothingEnabled` deliberately; reuse gradients/patterns; no per-frame string concat allocations in hot loops (pool vectors or inline math).
- Zero memory leaks: remove listeners on unmount, cancel rAF, null-out entities.
- 60fps means ≤ 16.6ms frame budget: update → render; nothing synchronous between frames ( no `alert`/`confirm`, no sync XHR).

## Self-check before final answer

- [ ] dt clamped; loop survives tab-hide and 8s sleep without entity tunneling.
- [ ] Keyboard + touch both drive identical intents; arrows don't scroll the page.
- [ ] Pause modal works via Esc/P and button; auto-pause on tab hide.
- [ ] High score persists across reloads; try/catch around storage.
- [ ] Replay restarts instantly without page reload.
