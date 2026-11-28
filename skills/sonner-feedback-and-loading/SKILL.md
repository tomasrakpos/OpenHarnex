---
name: sonner-feedback-and-loading
description: Consistent user feedback with sonner toasts (saved/copied/error/deleted) plus skeleton loaders and empty states (Lucide icon + title + hint + action) instead of blank screens.
license: MIT
author: OpenBeni
---

# Sonner Feedback & Loading States

## Goal

Every user action gets immediate, legible feedback; every wait is shaped (skeleton/shimmer), every empty screen teaches and offers a next step. No silent failures, no raw blank panels.

## Toasts (sonner) — the rules

1. `import { toast } from "sonner"` — never home-grown toast stacks.
2. **Match severity to outcome.** `toast.success()` for completed actions (saved, copied, synced), `toast.error()` for failures with a recoverable message, `toast.info()` for neutral notices, `toast.warning()` for near-misses. Never `toast.success` on a failed mutation.
3. **Copy style.** Short (≤ 8 words), sentence case, no exclamation marks, no emoji unless the product voice allows. Say what happened, not what the code did ("Saved to workspace", not "PUT /api/files 200").
4. **Errors are actionable.** Include what the user can do: `toast.error("Couldn't save — check your connection and retry.")`. Offer undo via `toast("Deleted", { action: { label: "Undo", onClick } })` for destructive-but-reversible actions.
5. **IDs to prevent spam.** Loading operations reuse an id: `const id = toast.loading("Syncing…"); … toast.success("Synced", { id })`. Never fire success+error for the same operation.
6. **Once per event.** Debounce/strict-mode guard double-fires (React StrictMode double-invokes effects — toasts live in event handlers, not effects).
7. **Position & duration.** One global `<Toaster richColors={false} position="bottom-center" closeButton />` (or product default); don't pass per-call styling. Duration: 3.5s default, 6s for errors with actions.

## Skeleton loaders — the rules

1. Prefer shape-matched skeletons (`animate-pulse` blocks approximating final layout) over spinners for content areas; spinners only for small inline pending states.
2. Skeleton mirrors the real component's geometry: avatar line, title line (w-2/3), body lines, card grid. Wrong-shaped skeletons read as jank.
3. No layout shift on resolve: reserve the container height or keep skeleton and content in the same grid cell.
4. Cap skeleton shimmer to the design token (e.g. `bg-muted`), honor reduced motion (`motion-reduce:animate-none`).
5. After ~10s without resolution, swap to a reassuring message with a cancel/retry affordance — never skeletons forever.

## Empty states — the rules

1. Anatomy: **Lucide icon** (size ~"size-8", `--muted-foreground`) → **title** (semibold, ≤ 6 words) → **descriptive hint** (one sentence, what this is / why it's empty) → **primary action button** ("Create first …").
2. Contextual, not generic: "No chats yet — start a conversation below" beats "No data".
3. Offer the single most valuable next action; optionally a secondary ("Browse examples"). Never a dead-end icon soup.
4. Never conflate "empty" with "loading" or "error": distinct copy for each of the three states.

## Self-check before final answer

- [ ] Every mutation in the code path emits exactly one correctly-severited toast.
- [ ] Every async list/detail view implements loading / empty / error (three distinct render branches).
- [ ] No raw spinners-of-doom; skeletons match final geometry.
- [ ] Destructive reversible actions expose Undo; irreversible ones confirm first.
