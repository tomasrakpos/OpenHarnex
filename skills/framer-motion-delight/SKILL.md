---
name: framer-motion-delight
description: Fluid React motion with framer-motion - page transitions, tab switches, accordions, hover/active micro-interactions, spring physics over linear easing, whileHover/whileTap scale, AnimatePresence exits, reduced-motion safety.
license: MIT
author: OpenBeni
---

# Framer Motion — Delight Without Distraction

## Goal

Motion that communicates state (where things come from, what changed, what's pending) — never decoration on top of ambiguity. Physics feel: springs, not linear tweens.

## When to animate (and when not to)

- Animate: entering/leaving elements, state transitions (idle→loading→done), focus handoff, reordering lists, validation feedback, onboarding hints.
- Do NOT animate: everything at once, gratuitous parallax, loops/particles that delay interaction, layout thrash during typing.
- Users who set `prefers-reduced-motion` get instant or fade-only variants — use `useReducedMotion()` and gate transforms/opacity accordingly.

## The core recipes

1. **Micro-interactions.** Buttons: `whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }}` with a fast spring. Chips/cards: subtle `y: -2` lift + shadow token on hover. Nothing beyond ±4px translation or ±4% scale for UI chrome.
2. **Springs over easings.** Default: `transition={{ type: "spring", stiffness: 380, damping: 32, mass: 0.8 }}`. Critically damped for snappy UI, underdamped only for playful moments (success checkmarks, mascot). Linear/`ease-in-out` only for opacity fades.
3. **Enter/exit with AnimatePresence.** Exit animations require the component to be a direct child of `<AnimatePresence>` with a stable `key`; use `mode="wait"` for tab/panel swaps, `popLayout` for reordering lists. Exit duration ≤ enter duration.
4. **Layout animations.** `layout` prop for accordions, expanding cards, sidebar collapse — it animates measured layout changes without manual FLIP math. Pair with `layoutId` for shared-element transitions (tab underline, lightbox thumbnails).
5. **Exit + initial defaults.** Cards/panels: `initial={{ opacity: 0, y: 12 }}` `animate={{ opacity: 1, y: 0 }}`. Respect `initial={false}` on first mount when hydrating persisted UI to avoid flash-animations on reload.
6. **Performance.** Animate only `transform` and `opacity` (GPU-composited); never `width/height/top/left` — use `scaleY`/`layout` instead. `will-change` only during the animation window. Keep 60fps: blur/filters on large areas are paint-costly.
7. **Orchestration.** Use `staggerChildren`/`delayChildren` in variants for lists (30–60ms steps), not per-item manual delays. Sequence: exit → layout → enter. Avoid waterfalling > 150ms total delay.
8. **Gestures.** `drag`-dismiss sheets: `drag="y" dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: 0.6 }}` and treat drag-to-dismiss threshold ≥ 120px or velocity > 500.

## Skeleton of a page transition

```tsx
<AnimatePresence mode="wait" initial={false}>
  <motion.main
    key={routeKey}
    initial={{ opacity: 0, y: 8 }}
    animate={{ opacity: 1, y: 0 }}
    exit={{ opacity: 0, y: -6, transition: { duration: 0.15 } }}
    transition={{ type: "spring", stiffness: 380, damping: 34 }}
  >
    {children}
  </motion.main>
</AnimatePresence>
```

## Self-check before final answer

- [ ] Every animated element either conveys state change or is removed.
- [ ] `useReducedMotion()` handled (or global MotionConfig reducedMotion="user").
- [ ] Only transform/opacity animated during interactive flows.
- [ ] AnimatePresence keys stable; exit animations present for removed elements.
- [ ] No animation blocks interaction (all controls interactive during/after animation).
