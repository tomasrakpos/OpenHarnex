# Harnex Studio — Native Component Library Expansion: Implementation Plan

Status: executed on branch `arena/4d17c891-openharnex`.

## Goals

1. Remove every trace of the 21st.dev / SC21 integration from Studio (UI, canvas islands,
   sandbox compiler, backend Pages Function, dev-server dependency installer, env keys) —
   verified dead-code-first, then deleted.
2. Grow the native catalog from **88** insertable entries (63 component defs + 25 templates)
   to **190+** genuinely distinct, insertable, deeply editable components.
3. Replace provider browsing with a clean, categorized Components panel: search, category
   chips, collapsible groups, favorites, recently used, and **true previews** rendered by
   the same engine that drives the canvas and the exporter.
4. Keep Canvas, Inspector, layers, AI patching, projects, versions, clipboard and export
   fully compatible.

## Architecture decisions

### Counting mechanism (unique-ID based)

`engine/registry.ts` exports a normalized `CATALOG: CatalogItem[]` where every entry has a
unique string key:

- component definitions → `comp:<type>`
- templates → `tpl:<id>`

Module construction throws on duplicate keys (fail fast at import time), and
`tests/studioCatalog.test.ts` asserts:

- all catalog keys are unique;
- `CATALOG.length` equals the number shown in the panel (`Studio (N)` header);
- every def renders (VNode) with default props and with every documented prop variant;
- every template builds, and inserts into a fresh document through `insertSpec`
  (nesting rules respected);
- `canAccept` rejects illegal placements;
- exported HTML contains no `component-21st` artifacts.

Saved components and (legacy) external assets are **not** part of the catalog count.

### Categories (panel order)

`layout · buttons · cards · navigation · forms · basic · hero · marketing · ai · dashboard ·
feedback · media · effects · ecommerce · advanced · custom(& saved)`

All 63 retained defs and 25 retained templates are remapped into this taxonomy
(`data`→`dashboard`, `interactive`→`navigation`/`feedback`/`media`/`effects` per component,
`advanced`(Sections)→`hero`/`marketing`/`forms`/`advanced` per template). i18n gains
`studio.cat.*` keys (en + fa).

### Previews — engine-rendered, no Babel, no arbitrary code

The old preview path compiled arbitrary third-party TSX with Babel inside an iframe
(`twentyfirst/sandboxCompiler.ts`) — the source of the "untransformed imports" class of
preview failures. It is deleted. New preview architecture:

`panels/LibraryPreviewModal.tsx` builds a throwaway `StudioDocument` containing the item's
default `NodeSpec`, then renders it with the **existing pure engine**:

- `componentRuntimeCss(doc)` + `generateNodeCss(doc, { mode: "export" })`
- `generateBodyHtml(doc, ctx)` (escape-only sanitizer — DOMPurify not needed because all
  output is already escaped/sanitized by the engine)
- `RUNTIME_JS` (our own constant) so modals/tabs/accordions/inView animations work.

The result loads in `<iframe sandbox="allow-scripts allow-modals allow-forms" referrerPolicy="no-referrer">`
— opaque origin, no parent access, no storage, no cookies. Generation is wrapped in
try/catch with a graceful fallback card, so a broken item can never crash Studio.
Preview == canvas == export, by construction.

### Deep customization

The Inspector already implements layout/flex/grid/dimensions/padding/margin/typography/
colors/gradients/borders+per-corner radius/effects(shadow layers via presets & raw CSS,
blur, backdrop)/transform/transition/state styles/responsive overrides/animation presets &
keyframes. Additions in this change:

- **Advanced section**: custom CSS properties (`--*`, sanitizer extended), HTML/ARIA
  attributes (data-*, aria-*, role, title, lang, dir, tabindex) via the existing
  `sanitizeAttributes`, and accessibility label fields.
- Per-component `fields` (Content section) extended for all new components using the
  existing FieldKind system (text/textarea/url/media/select/number/boolean/icon/items).

### Compatibility

- `StudioDocument.externalComponents` and `ImportedComponentAsset` types are removed.
  `parseDocument` ignores unknown fields, so **older project files still load**; legacy
  `component-21st` nodes are dropped at parse time (their runtime no longer exists) —
  everything else in the document is preserved. Documented in the final report.
- Node IDs remain engine-generated (`createId`), so collisions are impossible by design;
  the catalog test asserts stable unique IDs across defs/templates.
- Existing exports (HTML/CSS/JS ZIP), versions, autosave, clipboard, AI patch engine and
  Layers panel are untouched apart from the removed 21st branches.

## File map

**Deleted**

- `src/features/studio/twentyfirst/{analyzer,client,nativeCatalog,sandboxCompiler}.ts`
- `src/features/studio/panels/TwentyFirstPreviewModal.tsx`
- `src/features/studio/canvas/TwentyFirstIslands.tsx`
- `functions/api/twentyfirst.ts`, `functions/api/twentyfirst/[[path]].ts`,
  `functions/api/_lib/twentyfirstHandler.ts`
- `tests/twentyfirstIntegration.test.ts`, `tests/dom/twentyfirstStudio.dom.ts`

**Modified**

- `engine/{registry,render,document,types,sanitize,icons}.ts`
- `state/store.ts` (drop 21st methods + `interactiveCanvas`)
- `panels/{LibraryPanel,DesignPanel,Dialogs,libraryIcons}.ts(x)`, `shell/ViewportBar.tsx`,
  `canvas/Canvas.tsx`, `i18n.ts`
- `vite.config.ts` (drop dev 21st deps plugin, middleware branch, env keys), `.env.example`

**Added**

- `engine/catalog/helpers.ts` (TOKENS, str/num, readItems, iconSvg, template builders)
- `engine/catalog/defs-*.ts` (9 modules of new component definitions)
- `engine/catalog/templates-*.ts` (9 modules of new section templates)
- `panels/LibraryPreviewModal.tsx`, `panels/libraryPrefs.ts` (favorites/recents)
- `tests/studioCatalog.test.ts`, `tests/dom/studioLibrary.dom.ts`
- `docs/COMPONENT_RESEARCH.md`, `docs/COMPONENT_EXPANSION_PLAN.md`

## Batch execution order

1. Research inventory (done — `docs/COMPONENT_RESEARCH.md`).
2. 21st.dev removal sweep (frontend → backend → vite → env → tests), typecheck after each batch.
3. Engine groundwork: helpers extraction, category taxonomy, sanitizer `--*` support,
   runtime CSS for new effect primitives, new icon geometry.
4. New component defs (batched by category), then new templates (batched by category).
5. Catalog aggregation + counting + LibraryPanel rewrite (favorites/recents/preview modal).
6. Inspector advanced section.
7. Tests (unit + DOM), typecheck, production build, dev-server smoke.
8. Commit, push branch, open PR to `main`, merge if permitted.

---

## M5 addendum — component expansion (31 new defs, catalog 138 → 169)

Executed on branch `arena/205d63db-openharnex` as part of the inspector-overhaul task.
Method: every candidate was checked against the authoritative 138-type list
(`Object.keys(COMPONENTS)` via a temporary vitest dump — grepping `defs-*.ts` alone
undercounts, because ~33 defs are declared inline in `registry.ts`). Colliding or
near-duplicate candidates were dropped and replaced (e.g. the first draft's
`alert`, `toast`, `checkbox`, `switch`, `stepper`, `rating`, `carousel`, `pagination`,
`otp-input`, `logo-cloud`, `avatar-group`, `coupon-box`, `dock`, `tab-bar`,
`image-comparison`, `tag-input`, `tool-step`, `typing-indicator`, `progress-bar`,
`skeleton-card`, `side-nav`, `breadcrumbs`, `order-summary`, `testimonial-wall`,
`faq-section`, `newsletter`… all already existed or duplicated an existing type).
The 31 shipped additions are genuinely new units, not style variants:

**Content & business** (`defs-content2.ts`): article-card, case-study-card,
changelog-entry, course-card, job-card, event-card.

**Data viz** (`defs-dataviz2.ts`): funnel-chart, heatmap-grid (deterministic from
seed), gantt-chart (items `start,length`), sparkline (SVG, area-fill option),
progress-ring (SVG gauge), api-endpoint-list (method badges parsed from the
endpoint string). The catalog already treats chart types as separate components
(bar/line/donut), so these follow the same granularity.

**UX / AI / utility** (`defs-ux2.ts`): chat-thread, onboarding-checklist,
loading-spinner (reuses the `.hs-spin` runtime animation), reading-progress,
skip-link (a11y), typewriter-text (CSS steps reveal + caret), product-gallery,
filter-bar, countdown-timer.

**Marketing / commerce / layout** (`defs-mkt2.ts`): bento-grid, device-frame
(phone/laptop/browser), contact-info-block (label→icon rules), review-summary,
login-card + newsletter-inline (both hook the export form runtime via
`data-hs-form`), comparison-table + cta-banner (component gap-fills for concepts
that previously existed only as section templates — same precedent as hero-split,
which ships as both component and template), sticky-cta-bar, floating-action.

Runtime extensions in `engine/render.ts`: `.hs-skip-link`, gallery hover/active
rules, `@keyframes hs-typing` + `hs-caret-blink`; RUNTIME_JS gained three IIFE
blocks (reading-progress scroll listener, gallery thumbnail switching, live
countdown). All degrade gracefully on canvas (initial static state, same as
modal/drawer) and under `prefers-reduced-motion` (the export already neutralizes
`hs-*` animations).

Positioning note: sticky-cta-bar / floating-action / reading-progress use
`position:sticky|absolute` on canvas and `fixed` on export, decided by
`ctx.mode` at render time.

Tests: `tests/studioCatalogM5.test.ts` (27 tests — registration, valid vnode
trees, insert→serialize→parse round-trips with `checkIntegrity`, export bundle
hooks, per-component clamping/parsing/sanitization/mode assertions).
`tests/studioCatalog.test.ts` counts updated to 169 defs / 194 catalog entries;
`tests/dom/studioLibrary.dom.ts` badge assertion updated 162 → 193 (page root
remains non-insertable).

Gates (all executed): `npm run typecheck` (tsc -b) clean; `npx vitest run`
881/94 files; `npx vitest run --config vitest.dom.config.ts` 24/8;
`npm run build` ✓ 15.3s.

Note: the root `tsconfig.json` is solution-style (`files: []` + references), so a
bare `tsc --noEmit` checks nothing — always use `npm run typecheck` / `npm run build`.


---

## M6 addendum — Color-editor upgrades (inspector overhaul)

Scope: make every color entry point in the inspector use the in-frame
`StudioColorStudio` (zero native OS/browser color dialogs) and add pro-grade
color features plus a multi-stop gradient editor.

### Gradient engine (new module)

`src/features/studio/engine/gradient.ts` — pure, no React:

- `GradientModel` = `{kind: linear|radial|conic, angle, shape, posX, posY, stops[]}`
  where each stop is `{color, pos}` (position 0–100).
- `parseGradient(css)` — tolerant parser: multi-stop, `rgb(a)/hsl(a)` stops with
  parentheses-safe comma splitting, degree/turn/rad units, `to right`-style
  keyword angles (mapped to degrees), radial shape/center, conic `from` angle.
  Returns `null` for anything it cannot safely round-trip.
- `serializeGradient(model)` — normalized output (`linear-gradient(135deg, c 0%, …)`),
  clamps angles to 0–360 and positions to 0–100, omits the default radial center.
- `addGradientStop` (inserts at the widest gap midpoint, cap 12),
  `removeGradientStop` (floor of 2), `DEFAULT_GRADIENT`.

### StudioColorStudio upgrades

- **Input formats:** HEX (with `#RRGGBBAA`), `rgb()/rgba()`, `hsl()/hsla()`,
  `transparent`, and `var(--hs-tok-*)` values — with a HEX·RGB·HSL format
  switcher that rewrites the text field on toggle. Typed input commits only on
  a complete match (strict regex) so mid-typing drafts never fire `onChange`.
- **EyeDropper:** feature-detected `window.EyeDropper` (Chrome/Edge); the
  button only renders when the API exists. Cancelled picks keep the current color.
- **Recents:** confirmed colors (non-transparent) persist to localStorage under
  `openharnex-studio-color-recents` (capped 24, deduped, validated hex only,
  corruption-safe). Clearable from the palette tab.
- **Palette tabs:** document design tokens (color kind) → designer swatches →
  recents; token swatches show the literal color and picking one applies it.
- **var() handling:** a `var(--…)` value renders a read-only chip (picker is
  inert); choosing any color replaces the variable with a literal value.
  `StyleColor` resolves `var()` for the swatch preview.
- Pure helpers exported for tests: `parseColorString`, `formatCssColor`,
  `formatInFormat`, `hsvToRgb/rgbToHsv`, `rgbToHsl/hslToRgb`, `hexToRgb`,
  `rgbToHex`, `clamp`, `loadColorRecents/pushColorRecent/clearColorRecents`.

### DesignPanel background gradient editor

- Old two-stop `parseGradient` + native `<input type="color">` From/To inputs
  replaced by the engine module + per-stop `ColorInput` rows.
- Type select gains **Conic**; radial gains shape + center controls; every
  gradient type gets angle (linear/conic) where applicable.
- Stop editor: per-stop color (in-frame studio), position slider, add (widest
  gap, max 12), remove (min 2). Live local model (`gRef` + `writeGradient`)
  streams edits without re-parsing serialized CSS.
- Source-level test asserts `type="color"` never reappears in DesignPanel.

### i18n

14 new keys × EN/FA: `preview.studio.{formatLabel, cssVariable, variableHint,
eyedropper, swatches, tokenPalette, recents, clearRecents, gradStops, addStop,
removeStop, gradPosition, gradShape, gradCenter}`.

Tests: `tests/studioGradient.test.ts` (31 tests — parse/serialize round-trips
incl. conic/multi-stop/rgba stops, stop add/remove invariants, color math,
format parsing round-trips through the switcher with ±2/255 rounding slack,
recents persistence/corruption, generateNodeCss integration, source guard).

Gates (all executed): `npm run typecheck` clean; `npx vitest run` 912/95;
`npx vitest run --config vitest.dom.config.ts` 24/8; `npm run build` ✓ 16.4s.


---

## M7 addendum — Animation parity (inspector overhaul)

Audit of the animation pipeline (editor → canvas → export) against the
`NodeAnimation` model found three real parity bugs, all fixed at the engine
level. The editor itself already exposes every model field (preset, trigger,
duration, delay, easing, iterations, direction, distance, stagger, keyframes).

### Fixes

1. **Tall-element inView bug (render.ts `RUNTIME_TRIGGER_JS`).** The exported
   IntersectionObserver used `threshold: 0.15`; an element taller than ~6.7
   viewports can never reach a 15% intersection ratio, so its animation stayed
   `paused` on the invisible `from` frame **forever**. Now
   `threshold: 0, rootMargin: "0px 0px -10% 0px"` — fires when the element's
   top edge enters the top 90% of the viewport, at any height.
2. **No-JS graceful degradation (`exportSite`).** With JS disabled, inView
   elements stayed frozen invisible. Both `html` and `singleFile` exports now
   carry `<noscript><style>[data-hs-trigger="inView"], … * { animation-play-state:
   running !important; }</style></noscript>`.
3. **Self-contained component export (`exportComponent` + `Dialogs`).** The
   single-component download bundled CSS+HTML but no runtime, so inView/click
   components exported dead. `RUNTIME_JS` was split into `RUNTIME_TRIGGER_JS`
   (inView+click wiring, exported) + the rest; `exportComponent` now returns a
   `js` field (the trigger snippet only when the subtree uses JS-gated
   animations) and the download inlines it as `<script>`.

### Verified parity (unchanged, now test-enforced)

- Trigger CSS shapes: `load` plain shorthand; `inView` paused + `.hs-play`
  running; `hover` pure `:hover`; `click` `.hs-play` + reflow restart in
  runtime. `data-hs-trigger` attribute only for inView/click.
- Stagger: `:nth-child` targets with `delay + i·stagger`; hidden children
  excluded; canvas preview targets staggered children too.
- `iterations: 0` → `infinite` on export; canvas preview forces 2 iterations
  with a nonce-suffixed keyframe name so replay restarts.
- `prefers-reduced-motion`: CSS `animation: none !important` for `[class*="hs-"]`
  + runtime skips the observer.
- Custom keyframes compile in stable transform order (translate → scale →
  rotate) with opacity/blur clamping; `sanitizeAnimation` clamps all numeric
  ranges (duration ≤ 20000, iterations ≤ 100, keyframes ≤ 12, sorted).

Tests: `tests/studioAnimation.test.ts` (31 tests across keyframes, triggers,
runtime composition, degradation, component export, canvas preview,
sanitization).

Gates (all executed): `npm run typecheck` clean; `npx vitest run` 943/96;
`npx vitest run --config vitest.dom.config.ts` 24/8; `npm run build` ✓ 15.1s.

Known limitation (documented, not fixed): `hover`-trigger animations do not
fire on touch devices (`:hover` has no touch equivalent); the editor Play
button remains the only touch preview.


---

## M8 addendum — Responsive polish (inspector overhaul)

The responsive editing core was already in place (ViewportBar breakpoint
switcher, responsiveOverride scoping, desktop-first cascade, per-breakpoint
visibility, export media queries via `rangeFor`/`mediaFor`, configurable
`tabletMax`/`mobileMax`). M8 closed the remaining experience gaps:

1. **`deviceWidth` moved to `canvas/fit.ts`** — it lived in the heavy
   `Canvas.tsx` React module and was untestable; now a pure helper next to
   `canvasPad`/`fitZoom` with the same clamping contract:
   `mobile = min(390, mobileMax)`, `tablet = clamp(mobileMax+1 … 768 by
   tabletMax)`, `base = max(tabletMax+1, 1280)`. `Canvas.tsx` and
   `Dialogs.tsx` (PreviewDialog) updated to the `doc.settings` signature.
2. **Breakpoint keyboard shortcuts** — `1` / `2` / `3` switch desktop /
   tablet / mobile in `handleShortcut` (guarded by `isEditableTarget`, no
   modifier needed; digits were previously unused).
3. **Width feedback** — ViewportBar breakpoint tooltips now read
   `"<name> · <width>px · <shortcut>"`, plus a live monospace width chip
   next to the switcher (hidden below `sm` to keep the phone bar compact).
   PreviewDialog shows the frame width next to the device tabs.
4. **Tests** — 5 `deviceWidth` unit cases in `tests/studioUi.test.ts`
   (defaults, narrow tabletMax, narrow mobileMax, wide tabletMax, sanitizer
   boundaries); DOM smoke drives the real `1/2/3` keydown path and asserts
   the store breakpoint + width chip (`768px` → `390px` → `1280px`).

Verified unchanged: export cascade order (base rules → tablet media → mobile
media) matches `cascadeFor`; `applyStudioStyles` override-off semantics
(write base + clear conflicting child overrides) remain covered by
`tests/studioEngine.test.ts`.

Gates (all executed): `npm run typecheck` clean; `npx vitest run` 948/96;
`npx vitest run --config vitest.dom.config.ts` 24/8; `npm run build` ✓ 15.1s.
