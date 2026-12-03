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
