# Chat surface polish — 2026-12

Scope: the **chat surface** (lobby, thread, nav pill, credit meter, composer),
keeping the product's glass/pixel identity. Direction chosen with the owner:
*preserve the current identity, polish it* — not a re-skin.

Everything below was reproduced and then re-checked in a real Chromium session
(Playwright against the dev server) plus the repo's own suites:

| Check | Before | After |
| --- | --- | --- |
| `npm run typecheck` | 0 errors | **0 errors** |
| `npx vitest run` | 1583 passed / 143 files | **1595 passed / 144 files** |
| `npm run test:dom` | 83 passed / 20 files | **83 passed / 20 files** |
| `npm run build` | passes | **passes (19.4s)** |

`tests/themePolish.test.ts` is new (12 cases) and pins each fix below.

---

## 1. Theme had two sources of truth (correctness bug)

**Symptom.** With `theme: "system"` on a dark OS — or any `?theme=` link — the
page turned dark but the **nav pill**, the **credit pill** and the **lobby
shader** stayed on their *light* models: dark label text on a dark pill
(effectively invisible) and a near-white lobby behind a dark page whose own
title became unreadable.

**Cause.** Three different derivations of "is this dark?":

- `settings.ts` wrote `<html class="dark">` from `theme === "dark" || (system && OS dark)`.
- `AppNav.tsx`, `CreditJellyGauge.tsx` and `App.tsx` each re-derived it from the
  **stored preference**, so `"system"` (and a forced visit theme) never reached
  them.

**Fix.** One helper, `src/lib/theme.ts`, owns the class / `data-theme` /
`theme-color` write and exposes `useDocumentThemeTone()` (a subscription to
`<html class>`). `settings.ts`, `AppNav`, `CreditJellyGauge` and the lobby
shader all read from it now. `?theme=dark|light` is honoured before first paint
(same contract as the existing `?accent=`) and is **never persisted**.

## 2. The lobby shader could stay frozen on the wrong palette

The plasma canvas keeps painting its last frame. When the WebGL context is
lost (backgrounded tab, driver reset, VRAM pressure) nothing repainted it, so a
theme flip could leave the previous theme's frame on screen indefinitely.

- The CSS preset gradient now sits **under** the canvas, so no GPU frame ever
  means a blank band.
- `webglcontextlost` is handled: the browser's `webglcontextrestored` remounts
  the pipeline, and after repeated losses the component gives up and renders
  the gradient instead of looping forever.
- `App.tsx` no longer derives the palette from the stored preference (see §1).

## 3. The credit meter fought the accent

Green (142°) → amber → crimson is a traffic light that matched neither the
ember-orange nor the violet accent — and it was the loudest colour on the page.
It now rests in the **visit's accent**, walks through amber and ends in crimson
as the balance empties: colour still *means* something, the resting state
belongs to the product.

## 4. Typography: display face vs. reading face

Every paragraph — chat replies, buttons, settings labels — was set in the pixel
display face at 12–15px. Two problems, one visual and one temporal:

- Pixel faces are deliberately low-resolution: at body sizes the 1–2px strokes
  and flat lowercase rhythm cost real reading speed (clearest on a phone).
- The pixel face loaded *after* first paint, so on a cold load the first
  paragraphs rendered in one face and were re-rendered in another mid-read.

Now:

| Token | Family | Used for |
| --- | --- | --- |
| `--font-ui` | Inter (self-hosted, `font-display: optional`) | prose, UI, forms |
| `--font-display` | Pixelify Sans / Geist Pixel | the lobby hero line |
| `--font-sans` | pixel stack | wordmark, brand moments |
| monospace | JetBrains Mono | code, ids |

Persian switches to Vazirmatn as a whole (the pixel faces have no Arabic
glyphs, so the old stack fell through per-glyph and mixed baselines). Weight
tokens moved from the pixel-tuned 540/620/680 ramp to a standard 450/550/600.

## 5. Performance tier was over-reaching

`html[class*="backdrop-blur"]` matched any element whose class list merely
*mentioned* a blur (including hover variants), repainting it with an opaque
`rgba(24,24,27,.95)` on the low tier. The rules now name the utilities they
mean.

## 6. Phone safe area

The composer and the lobby bottom padding ended at `0.75rem`/`1.5rem`, i.e.
under the home indicator. Both now add `env(safe-area-inset-bottom)`.

---

## Screenshot

`docs/ui-polish-2026-12.png` — before/after on the base commit vs. this branch,
same account, same prompts, same viewports.

## Deliberately not changed

- Hero copy, glass material, palette, motion language, nav structure.
- `useAccent`/`?accent=` behaviour (untouched; `?theme=` follows the same
  contract).
- Studio keeps its own neutral/orange `hx-theme` scope.

---

## Follow-up: "the site is just a white page"

Reported after the first push. Two separate causes, both fixed:

1. **The preview host was rejected (the actual cause).** The dev server only
   accepted `localhost`/IP host names, so the browser-facing preview URL
   (`<port>-<sandbox>.e2b.app`) got
   `403 Blocked request. This host is not allowed.` — no HTML, no bundle, a
   white tab. This checkout's gitignored `.env` now sets
   `DEV_HOST=0.0.0.0` + `DEV_ALLOWED_HOSTS=.e2b.app,.e2b.dev` (and
   `VITE_PREVIEW_MOCK_AUTH=1` so the chat surface can be opened without a
   Supabase project). Both variables are documented in `.env.example`.
   A local host header now returns **200** and the app paints.
2. **A failed boot had nothing to say.** `index.html` rendered an empty
   `#root` and waited for a module that could fail silently. A pre-React guard
   now shows a theme-correct "OpenHarnex could not start / Reload" card when the
   bundle fails to load or nothing has painted after 12s, and `main.tsx`
   disarms it the moment React mounts. Both inline boot scripts are also scoped
   in an IIFE so one failing line cannot abort the rest of the `<head>`.

Re-checked in Chromium: preview host → app paints; entry module blocked on
purpose → the readable card appears instead of white; guard stays silent once
the app is up.
