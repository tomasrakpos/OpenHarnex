# Harnex Studio — Component Source Research Inventory

Date: 2026-12-03 · Scope: research performed for the native component library expansion
(removal of the 21st.dev integration and growth of the native catalog to 150+ insertable components).

## Method & constraints

- The sandbox network allowlist covers `github.com`, `codeload.github.com`, `api.github.com`,
  `registry.npmjs.org` and `pypi.org`. Marketing/registry websites (ui.shadcn.com,
  ui.aceternity.com, magicui.design, reactbits.dev, originui.com, radix-ui.com,
  ui.mantine.dev, flowbite.com, daisyui.com, headlessui.com, ui.tremor.so, motion.dev,
  framer.com, webflow.com, mui.com, 21st.dev) are **not directly reachable** from this
  environment, so component catalogs were inspected through each project's **public GitHub
  repository** (directory trees, registry JSON manifests, docs sources) via the GitHub REST API.
- No component source code was copied into this repository. Only **component names, category
  taxonomies, and publicly documented design patterns** were used as inspiration. Every
  implementation here is an original Harnex-native `NodeSpec`/VNode definition built on the
  existing engine (structured, editable, exportable).
- Licenses observed during the inspection: shadcn/ui (MIT), MagicUI (MIT), daisyUI (MIT),
  HeadlessUI (MIT), Mantine (MIT), MUI (MIT), Radix (MIT), Flowbite (MIT), Tremor (Apache-2.0),
  react-bits (custom/NOASSERTION — names used for inspiration only, no code or assets taken).

## Sources actually inspected (2026-12-03)

### 1. shadcn/ui — `github.com/shadcn-ui/ui` (MIT)
Inspected `apps/v4/registry/new-york-v4/ui` (63 primitives) and `…/blocks`
(dashboard-01, login-01…05, sidebar-01…16, signup-01…05).
Catalog observed: accordion, alert, alert-dialog, aspect-ratio, attachment, avatar, badge,
breadcrumb, bubble, button-group, button, calendar, card, carousel, chart, checkbox,
collapsible, combobox, command, context-menu, dialog, direction, drawer, dropdown-menu,
empty, field, form, hover-card, input, input-group, input-otp, item, kbd, label, marker,
menubar, message, message-scroller, native-select, navigation-menu, pagination, popover,
progress, radio-group, resizable, scroll-area, select, separator, sheet, sidebar, skeleton,
slider, sonner, spinner, switch, table, tabs, textarea, toggle, toggle-group, tooltip.
**Adopted patterns:** empty state, spinner, input-otp, attachment/bubble & message primitives
(AI chat), chart, calendar, command palette, sidebar navigation, breadcrumb, pagination,
separator/kbd/label basics, dashboard & login block compositions.

### 2. MagicUI — `github.com/magicuidesign/magicui` (MIT)
Inspected `registry.json` (258 items: 79 UI components + 177 examples) and repo tree.
Catalog observed (selection): shimmer-button, border-beam, animated-beam, shine-border,
marquee (+marquee-logos), bento-grid, number-ticker, meteors, particles, glare-hover,
sparkles-text, typing-animation, word-rotate, animated-gradient-text, text-reveal,
morphing-text, aurora-text, hyper-text, kinetic-text, text-3d-flip, icon-cloud,
avatar-circles, dock, terminal, file-tree, grid/dot/hexagon/striped/retro patterns,
animated-grid-pattern, flickering-grid, light-rays, dotted-map, confetti, pulsating-button,
ripple-button, rainbow-button, interactive-hover-button, magic-card, neon-gradient-card,
safari/iphone mockups, hero-video-dialog, code-comparison, scroll-progress, animated-list,
animated-circular-progress-bar, animated-theme-toggler, dither, pixel-image, highlighter.
**Adopted patterns:** animated/shine borders, gradient text, dot/grid pattern backgrounds,
aurora-style animated gradient sections, terminal panel, file tree, marquee logo strips,
bento compositions, number/stat emphasis, typing/thinking indicators, spotlight cards.

### 3. react-bits — `github.com/DavidHDev/react-bits`
Inspected `src/content/{Animations,Backgrounds,Components,Micro,TextAnimations}` listings.
Categories observed: Animations (ClickSpark, ElectricBorder, FadeContent, GradualBlur,
Magnet, StarBorder, Ribbons, Strands…), Backgrounds (Aurora, DotGrid, GridMotion, Threads,
Waves, Silk, Particles, Plasma, Topography…), Components (AccordionGallery, AnimatedList,
BorderGlow, CardNav, CardSwap, Carousel, Counter, Dock, GlassSurface, InfiniteMenu,
MagicBento, Masonry, ProfileCard, ScrollStack, SpotlightCard, Stepper, TiltedCard…),
Micro (PeekRating, PromptBar, SquishSwitch, StatusMark, SwipeToast…), TextAnimations
(BlurText, CountUp, DecryptedText, GlitchText, GradientText, RotatingText, ScrollReveal,
ShinyText, SplitText, TextType…).
**Adopted patterns:** gradient/rotating text treatments, spotlight & border-glow cards,
masonry/grid galleries, stepper compositions, prompt bars (AI), rating micro-interactions,
status marks, scroll-reveal sections (implemented with the engine's native inView animation
system rather than JS).

### 4. daisyUI — `github.com/saadeghi/daisyui` (MIT)
Inspected `packages/daisyui/src/components` (68 component stylesheets).
Catalog observed: alert, avatar, badge, breadcrumbs, button, calendar, card, carousel, chat,
checkbox, collapse, countdown, diff, divider, dock, drawer, dropdown, fab, fieldset, fileinput,
filter, footer, hero, hover3d, hovergallery, indicator, input, kbd, label, link, list, loading,
mask, megamenu, menu, mockup, modal, navbar, otp, progress, radialprogress, radio, range,
rating, select, skeleton, stack, stat, status, steps, swap, tab, table, textarea, textrotate,
timeline, toast, toggle, tooltip, validator.
**Adopted patterns:** chat bubbles, OTP input, rating stars, steps/stepper, stat tiles,
status pills, countdown/discount emphasis, hero layouts, footer, validation states,
diff/comparison layouts.

### 5. HeadlessUI — `github.com/tailwindlabs/headlessui` (MIT)
Inspected `packages/@headlessui-react/src/components`.
Catalog observed: disclosure/accordion, combobox, dialog, focus-trap, field/fieldset/label/
legend, listbox, menu, popover, radio-group, select, switch, tabs, tooltip, transition.
**Adopted patterns:** accessible disclosure (accordion), menu/popover structure, fieldset/
legend semantics for radio & checkbox groups, switch semantics. (Behavioral parity in Studio
is achieved with native HTML `<details>`, `<dialog>`, and the existing runtime JS — no
HeadlessUI dependency added.)

### 6. Mantine — `github.com/mantinedev/mantine` (MIT)
Inspected `packages/@mantine` package list: carousel, charts, code-highlight,
colors-generator, core, dates, dropzone, emoji, form, hooks, lightbox, modals, notifications,
nprogress, schedule, spotlight, store, tiptap.
**Adopted patterns:** chart types (bar/line/donut), notifications/toasts, dates/calendar
widget, spotlight, dropzone (file upload exists natively), schedule/agenda panel.

### 7. MUI — `github.com/mui/material-ui` (MIT)
Inspected `packages/mui-material/src` (~180 component folders).
Notable observed: AppBar, Autocomplete, AvatarGroup, Backdrop, Badge, BottomNavigation,
Breadcrumbs, ButtonGroup, Card family, Chip, CircularProgress, Collapse, Container, Dialog,
Divider, Drawer, Fab, Grid, ImageList, InputAdornment, LinearProgress, List family, Menu,
MobileStepper, Pagination, Paper, Popover, Rating, Select, Skeleton, Slider, Snackbar,
SpeedDial, Stack, Stepper family, Switch, Tab family, Table family, TablePagination, Tabs,
TextField, ToggleButton, Toolbar, Tooltip.
**Adopted patterns:** avatar groups, chips/tags, KPI & stack layouts, image lists/grids,
rating, stepper, snackbar/toast, table pagination, app-bar navigation, speed-dial-style
action clusters (as static compositions).

### 8. Radix Primitives — `github.com/radix-ui/primitives` (MIT)
Inspected `packages` (core/, react/). The host app already depends on `@radix-ui/react-*`
packages (alert-dialog, checkbox, collapsible, dialog, dropdown-menu, label, popover,
progress, select, slider, slot, switch, tabs, tooltip) for the Studio chrome itself.
**Adopted patterns:** primitive composition semantics (dialogs/popovers/menus) mirrored in
the native catalog via `<dialog>`, `<details>`, and runtime JS.

### 9. Flowbite — `github.com/themesberg/flowbite` (MIT)
Inspected `src/components` (accordion, carousel, clipboard, collapse, datepicker, dial,
dismiss, drawer, dropdown, input-counter, modal, popover, tabs, tooltip) and the docs agent
sources which enumerate: alerts, avatar, badges, banners, bottom-navigation, breadcrumb,
buttons, cards, carousel, chat-bubble, clipboard, datepicker, device-mockups, highlight,
code-tabs, navbar, pagination, progress, spinner, toast, timeline and form controls.
**Adopted patterns:** input-counter (quantity stepper), banners, chat bubbles, badges,
date picker entry, navbar compositions.

### 10. 21st.dev — `github.com/21st-dev/*` (public repos) + this repo's former integration code
The 21st.dev website/MCP API is not reachable from this sandbox. The registry model was
inspected via the public `21st-dev/skill` repository README (search/get/theme/add CLI over
shadcn-compatible registry URLs such as `https://21st.dev/r/<author>/<slug>`),
`21st-dev/21st-sdk`, and `21st-dev/magic-mcp`, plus the repository's own former client code
(`src/features/studio/twentyfirst/*`, `functions/api/_lib/twentyfirstHandler.ts`) which
encoded the catalog/diagnostic/manual-import contract.
**Outcome:** the external integration is being **removed** from Studio per mission; the
inspiration value (registry-driven discovery) is replaced by a fully native catalog with
real previews rendered through the same engine used by the canvas and exporter.

### 11. Tremor — `github.com/tremorlabs/tremor` (Apache-2.0)
Repository tree query did not resolve component paths in this session; the dashboard pattern
set (metric cards, bar/line/area/donut charts, timelines, badges) was instead cross-checked
against Mantine charts and MUI dashboard-adjacent components. **No Tremor-specific claims
are made.**

### 12. Not inspectable from this environment (honesty note)
- **Origin UI** (originui.com): no public GitHub repository found (`origin-ui/origin` → 404);
  website not on the network allowlist. Not inspected; no Origin-specific patterns claimed.
- **Aceternity UI** (ui.aceternity.com): official repository not found via GitHub search in
  this session; website not reachable. Not inspected directly. Its widely-known pattern names
  (background beams/spotlight/lamp/timeline) overlap with MagicUI/react-bits items above,
  which were inspected.
- **Framer, Webflow, Motion.dev sites**: template marketplaces / animation docs; not reachable
  from this sandbox. Motion's animation vocabulary (spring, stagger, layout transitions)
  informed the engine's existing animation presets; no site-specific inspection claimed.

## How research maps to the new catalog

| Research source patterns | New Harnex catalog areas |
| --- | --- |
| shadcn/ui primitives + blocks | Cards (feature/pricing/product/profile/testimonial/notification), feedback (empty, spinner, toast, alert stack), forms (OTP, fieldset), dashboard (table panel, calendar, chart panels), AI (message, bubble, prompt bar), navigation (sidebar, breadcrumb, pagination, command) |
| MagicUI effects registry | Effects category (shine border, dot/grid patterns, aurora, gradient text, spotlight, terminal, marquee logos), animated hero/CTA variants |
| react-bits | Text/gradient treatments, spotlight & glow cards, masonry & photo grids, steppers, prompt bars, scroll-reveal sections (native inView animations) |
| daisyUI | chat bubbles, OTP, rating, steps, stat tiles, status pills, countdown/discount, hero/footer layouts |
| Mantine/MUI | chart primitives (bar/line/donut), KPI grids, activity feeds, avatar groups, snackbars/toasts, tables with pagination |
| Flowbite | quantity steppers, banners, navbar compositions, datepicker entry |
| HeadlessUI/Radix semantics | accessible markup in native renderers (roles, labels, `<details>`, `<dialog>`) |
| 21st.dev (former integration) | removed; discovery replaced by native categorized catalog with engine-rendered previews |
