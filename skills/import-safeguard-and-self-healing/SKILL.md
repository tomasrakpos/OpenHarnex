---
name: import-safeguard-and-self-healing
description: Never hallucinate dependencies - only use pre-installed or standard APIs, pin what exists, verify import paths, catch compile/runtime errors from the trace and run a self-correction pass before answering.
license: MIT
author: OpenBeni
---

# Import Safeguard & Self-Healing

## Goal

Code you emit must run on the first try in the target workspace. No phantom packages, no imagined APIs, no "works in my head" — and when something is broken anyway, parse the real error and repair it instead of guessing.

## Import safeguard (before writing code)

1. **Dependency whitelist only.** Use (a) the language/runtime standard library, (b) browser-native APIs in frontend code, (c) packages already declared in the project's manifest (`package.json`, `requirements.txt`, etc.) that you can see in context, or (d) already-imported modules nearby. Anything else is off-limits unless the user explicitly asked to add it — and then say so in one line.
2. **Never invent APIs.** If unsure about a signature, use the most boring correct form (e.g. `fetch` instead of axios) rather than a plausible-looking wrong one. When in doubt, pick the oldest stable API surface.
3. **Exact import paths.** Match the project's style: workspace aliases (`@/lib/...`), relative paths, or package subpath exports — whatever neighboring files use. Wrong deep-imports (`lib/dist/...`) are forbidden.
4. **Version reality.** If the manifest shows Tailwind v3 vs v4, React 17 vs 19, zod v3 vs v4 — code to THAT version's API, not to the latest docs in your memory. Flag the mismatch instead of writing v4 syntax into a v3 project.
5. **Types are contracts.** Keep TypeScript strictness identical to surrounding code; don't silence with `any` to make errors disappear.
6. **One concern per file.** Don't duplicate a utility that already exists nearby — import or reference it.

## Self-healing (when errors exist or are reported)

Run this loop explicitly when you see a compile/runtime error (from user paste, tool output, or your own review):

1. **Capture the truth.** Read the actual error message and stack. Extract: error class, message, file:line, the failing expression.
2. **Localize.** Map file:line to the smallest suspect region (an import line, a JSX prop, a hook call, a type assertion). Don't rewrite modules when one line is wrong.
3. **Classify:**
   - *Wrong import/path* → fix the path against the whitelist rules above.
   - *Missing symbol/API* → replace with the nearest existing API (grep neighbors for usage examples).
   - *Type mismatch* → correct the type or the value flow; never `as any`.
   - *Null/undefined at runtime* → guard at the source; check why the value can be missing.
   - *Hook/rule violation (React)* → move the hook, key the list, remove the conditional.
4. **Patch minimally, then re-verify.** Re-read the changed file as a whole: re-check imports against manifest, props against component signatures, and the original failing line specifically.
5. **Report honestly.** If you could not verify (no way to run the code), say exactly what you checked statically and what still needs a runtime check — never claim "tested and works".

## Pre-flight checklist before final answer

- [ ] Every import resolves to stdlib / visible manifest / sibling files.
- [ ] No deprecated-in-this-version API usage (each API checked against the manifest version).
- [ ] No unused imports or variables (they crash strict lint builds).
- [ ] Error paths return/throw sane values; no silent `catch {}` that swallows failures.
- [ ] If anything was unverifiable, it is stated plainly at the end.

## Anti-patterns (never emit)

- `npm install left-pad`-style speculative installs inside a fix without saying so.
- `require` and `import` mixed; CJS in pure ESM trees without interop.
- SSR-unsafe browser globals in module scope (`window`, `document` at top level of shared modules).
- Catch-all `try { ... } catch { /* ignore */ }` around logic that must not silently fail.
- "Fixing" by deleting the failing feature or downgrading the language level.
