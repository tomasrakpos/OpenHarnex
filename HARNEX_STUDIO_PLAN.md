# Harnex Studio — Architecture & Honest Status

Harnex Studio is a visual website builder that opens **inside** OpenHarnex
(no redirect) from the **Harnex Studio** pill in the chat composer
(new chat + thread composer). It is an original implementation: no UI, icons,
branding or code from Framer / Webflow / GrapesJS / Puck / Craft.js. It reuses
the app's design tokens (`--primary`, `--surface-*`, glass classes, radii,
fonts) — no new palette.

## Status legend
- **Implemented** — code exists and is wired into the UI.
- **Unit-tested** — covered by `tests/studioEngine.test.ts` (Node, default suite).
- **DOM-smoke-tested** — exercised by `tests/dom/studioSmoke.dom.ts` (jsdom, real React tree).
- **Not browser-verified** — no real browser was available in the build
  environment; nothing below has been visually checked or tested with a real
  mouse/keyboard. Treat the UI as *needs a manual QA pass*.

## Architecture (Engine ⟂ Interface ⟂ Renderer)

```
src/features/studio/
  launcher.tsx          tiny always-loaded store + <StudioHost/> (lazy, z-80, #studio hash)
  StudioEntryButton.tsx composer pill (GlassButton variant="pill"), prefetches chunk on hover
  StudioWorkspace.tsx   lazy chunk root: toolbar, panels, canvas, shortcuts, autosave
  engine/   (pure TS, no React)
    types.ts            document model v1: node{id,type,parent,children,props,styles[bp][state],
                        responsiveHidden,animation,attributes,classes,hidden,locked}
    document.ts         immutable ops: insert/remove/duplicate/move/wrap/setProps/setStyles/
                        updateNode/settings, validateSpec, parse/serialize, checkIntegrity,
                        styleSource (set/inherited/unset), limits (2500 nodes, depth 40)
    registry.ts         ~27 components, nesting rules (canAccept), templates, tokens
    render.ts           ONE renderer (VNode) for canvas + export; CSS generation
                        (desktop-first media queries, state pseudo-classes), runtime JS
    sanitize.ts         CSS property/value allowlist, stylesheet sanitizer, URL checks
    aiPatch.ts          AI context builder, JSON extraction, typed patch parser,
                        scope-checked all-or-nothing patch application
  state/
    store.ts            zustand: history (120, 700 ms coalescing), selection, hover,
                        breakpoint, state, zoom, clipboard, AI draft/accept/revert
    persistence.ts      own Dexie DB `openharnex-studio`: projects, versions (30/project), components
  canvas/               script-less same-origin iframe + React portal; editor chrome in a
                        separate overlay (outlines, badge, resize handles, drop line)
  panels/               Library, Layers, Design, Interact, Code (Monaco), AI, dialogs
  shell/                Toolbar, ContextMenu
  ai/client.ts          reuses the app's model routing (BYOK providers / server routers)
```

## Feature status

| Area | Status |
|---|---|
| Entry pill in composer, smooth in-app transition, Back to chat, `#studio` deep link + browser back | Implemented, DOM-smoke-tested (workspace mount) |
| Toolbar: name (rename), save status, undo/redo, desktop/tablet/mobile, zoom ±/100%/fit, preview, export, page settings, AI, shortcuts, projects (new/open/import/delete) | Implemented; preview/export/settings dialogs DOM-smoke-tested |
| Library: 6 categories, search, drag to canvas/layers, click-to-insert (smart parent), saved components (save from context menu, delete) | Implemented |
| Nesting validation (canAccept) on drop/move/paste/AI insert | Implemented, unit-tested |
| Canvas: hover/selection outlines outside the render, insertion line, resize handles (width/height), multi-select (Shift/⌘), move-drag, double-click inline text edit, context menu, zoom | Implemented; render + context menu DOM-smoke-tested; **drag/resize geometry not browser-verified** |
| Inspector (General, Content, Layout, Position, Typography, Background, Borders, Effects, Transform, Transitions, Responsive) | Implemented — every control writes to the document |
| Responsive: per-breakpoint styles, set/inherited/unset dots, per-property reset, overrides list, per-breakpoint visibility; mobile edits never touch desktop | Implemented, unit-tested (cascade), DOM-smoke-tested (media query output) |
| State editor: default / hover / active / focus / focus-visible / disabled (canvas preview via `data-hs-state`, export via pseudo-classes) | Implemented |
| Animations: fade, slide (4 directions), scale, rotate, blur, + custom keyframe timeline (≤12 keys); triggers load / in-view (scroll into view) / hover / click; duration, delay, easing, distance, repeat/infinite, direction, stagger; preview button | Implemented. **Scroll-linked (scrubbed) animation is NOT implemented** — "scroll" means "when scrolled into view" |
| Layers: tree, collapse, rename, drag reorder/nest (validated), hide, lock, context menu, synced selection | Implemented |
| Code: per-element CSS (current breakpoint+state, allowlisted), Custom HTML (DOMPurify), page CSS (sanitized), page JS, read-only generated HTML/CSS/JS | Implemented. Monaco is fetched from jsDelivr on first use; a plain textarea editor is used until then or if it cannot load |
| User JS isolation | User JS never runs in the editor. It only runs in the Preview dialog iframe (`sandbox="allow-scripts …"`, **no** `allow-same-origin` → opaque origin, no app cookies/storage/DOM) and in exported files |
| AI element editing: structured context of the selection only, typed JSON patch ops, scope check (no edits outside the selection), all-or-nothing, preview as draft, compare before/after, accept (one undo step), reject, revert from history, multi-select, empty-section generation, structure toggle | Implemented, unit-tested (patch engine), DOM-smoke-tested (draft→compare→accept→revert, out-of-scope rejection). **Real model output quality not verified** (no provider keys in this environment). The offline demo provider is not supported |
| Undo/redo, debounced autosave (900 ms), auto version every 5 min of editing, manual versions (⌘S / settings), restore (snapshots current first) | Implemented |
| Export: ZIP (index.html, styles.css, script.js, project JSON), single-file HTML, project JSON, component HTML, copy component HTML/CSS | Implemented |
| Import project JSON (validated, fresh id) | Implemented |

## Honest limitations / not done
- **No real-browser QA yet.** Pointer drag-and-drop, resize, inline editing, scrolling,
  RTL layout and dark/light visuals have not been checked in a browser.
- **Publish** = export only. There is no hosting/deploy step and therefore no publish
  permission model; the Export button says "Export", not "Publish".
- **Export quality:** output is clean static HTML/CSS + a small vanilla runtime
  (`script.js`) for in-view/click animations, tabs and modals (accordion/dropdown use native `<details>`). It is not minified, has no
  asset pipeline (images stay as the URLs you entered), and custom user JS is shipped
  as-is. It is *not* claimed to be production-optimized.
- Scroll-linked animations, per-element interactions beyond animation triggers
  (e.g. "click → toggle class on another element"), CMS/data binding, multi-page sites,
  and collaborative editing are not implemented.
- Layers drag uses native HTML5 DnD (keyboard reordering of layers is not available;
  use cut/paste or the Layout controls).
- Projects are stored locally (IndexedDB) only — no cloud sync.
- The jsdom smoke test needs **Node ≥ 22** (installed jsdom 31); CI runs Node 20, so it is
  kept out of the default suite: run `npm run test:dom` locally on Node 22.

## Verification (this build)
- `npx tsc -p tsconfig.app.json --noEmit` → 0 errors
- `npx vitest run` → 529/529 (63 files; includes 22 studio engine tests)
- `npm run test:dom` (Node 22) → 1/1: mounts workspace, inserts template + elements,
  renders all nodes in the canvas iframe, visits all 4 inspector tabs, mobile+hover
  editing, duplicate/undo/redo/copy/paste/delete, Ctrl+Z shortcut, CSS reaches canvas,
  context menu duplicate, AI draft/compare/accept/revert, preview sandbox attributes,
  export & settings dialogs; zero console errors
- Low-memory production build → exit 0; studio is a separate ~231 kB lazy chunk
  (`StudioWorkspace-*.js`); the entry bundle contains no studio code.

## Small changes outside the studio
- `src/components/ui/dialog.tsx`: `DialogOverlay` no longer forwards the `rise` prop to the
  DOM (fixes a React warning for every dialog in the app; no visual change).
- `src/index.css`: studio block (entrance animation, canvas dot grid, z-index lift for
  Radix dialogs/popovers while the studio is open). Placed before the Build Result Card
  block to respect `tests/artifactCard.test.ts`.
- `src/App.tsx`: mounts `<StudioHost/>`. `ThreadComposer.tsx` / `EmptyState.tsx`: add the pill.
- `src/lib/i18n.ts`: `studio.title`, `studio.entryHint` (en/fa).
- `package.json`: `@monaco-editor/react`, `test:dom` script; `vitest.dom.config.ts`.
