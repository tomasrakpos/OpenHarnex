---
name: shadcn-ui-patterns
description: Best practices for building accessible React UIs with shadcn/ui (Radix primitives) - Dialog, Sheet, DropdownMenu, Tabs, Card, Button, Avatar; keyboard navigation, ARIA, composition patterns.
license: MIT
author: OpenBeni
---

# shadcn/ui Patterns

## Goal

Produce shadcn/ui-quality components: accessible Radix primitives, keyboard-first interaction, clean composition — never raw `div onClick` soup.

## Rules (always)

1. **Use the primitive, not the HTML element it replaces.**
   - Modal content → `Dialog` / `DialogContent` / `DialogHeader` / `DialogTitle` / `DialogDescription` / `DialogFooter`. Never build your own overlay with `position: fixed`.
   - Side panel / mobile nav → `Sheet` (side="left" | "right").
   - Menus → `DropdownMenu` (+ `DropdownMenuTrigger asChild`), never a hand-rolled popup.
   - Section switching → `Tabs` / `TabsList` / `TabsTrigger` / `TabsContent`.
   - Structure → `Card` / `CardHeader` / `CardTitle` / `CardDescription` / `CardContent` / `CardFooter`.
2. **Composition over configuration.** Prefer `children` + slots over a giant `config` object. One component = one responsibility; extract `UserAvatarMenu`, `SearchField`, etc. when a file exceeds ~200 lines or a JSX branch exceeds ~25 lines.
3. **`asChild` for triggers.** When a custom button/element must be the trigger, use `<Button asChild><SomeLink/></Button>` — never nest interactive elements.
4. **Accessibility is non-negotiable.**
   - Every icon-only button gets an `aria-label`.
   - `DialogContent` always contains a `DialogTitle` (use `sr-only` if visually hidden).
   - Focus rings stay visible (`focus-visible:ring-2`); never `outline-none` without a replacement.
   - Interactive rows use `role` correctly; lists of actions inside menus are `MenuItem`s, not `<div onClick>`.
   - Respect `prefers-reduced-motion` for any animation.
5. **Keyboard model.** Menus/Dialogs/Tabs from Radix already handle arrow keys, Home/End, Escape, typeahead. Verify: Tab order logical, Escape closes, focus returns to trigger, no focus trap leaks.
6. **Variants with cva.** Use `class-variance-authority` (the shadcn pattern) for variant maps (`variant`, `size`) instead of ad-hoc `isPrimary && ...` ternaries in JSX.
7. **Theming via CSS variables.** Reference tokens (`bg-background`, `text-muted-foreground`, `border-border`, `ring-ring`) rather than raw hex values; supports dark mode for free.
8. **Controlled vs uncontrolled.** Use controlled state (`open`/`onOpenChange`, `value`/`onValueChange`) when state must sync with URL, toasts, or async actions; otherwise Radix uncontrolled is fine.

## Common mistakes to avoid

- Putting a `Button` inside an `<a>` or an `<a>` inside a `Button` without `asChild`.
- Forgetting `DialogDescription` (screen readers) or using a `<p>` where `DialogTitle` is required.
- Overriding Radix with `z-[9999]` instead of the project's z-index scale.
- Duplicating the whole component for one class change — extend via `className` + `cn()` merge instead.
- Client-side-only validation with no `aria-invalid` / `aria-describedby` wiring.

## Worked example (Dialog + form)

```tsx
<Dialog open={open} onOpenChange={setOpen}>
  <DialogTrigger asChild>
    <Button variant="outline">Edit profile</Button>
  </DialogTrigger>
  <DialogContent className="sm:max-w-md">
    <DialogHeader>
      <DialogTitle>Edit profile</DialogTitle>
      <DialogDescription>Your changes are saved locally until you sync.</DialogDescription>
    </DialogHeader>
    <form onSubmit={onSubmit} className="grid gap-3">
      <Input name="name" aria-label="Display name" required />
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
      </DialogFooter>
    </form>
  </DialogContent>
</Dialog>
```

## Self-check before final answer

- [ ] Every interactive element is keyboard reachable and labelled.
- [ ] No hand-rolled overlays/menus that bypass focus management.
- [ ] Loading/disabled states are reflected in the triggering control.
- [ ] Classes merge with `cn()` (no duplicate Tailwind conflicts).
