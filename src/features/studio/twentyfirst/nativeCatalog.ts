// Native Harnex Component Library — zero external API keys, works offline,
// adapts to Harnex Studio CSS design tokens, and exposes real editable props & variants.

import type { ImportedComponentAsset } from "../engine/types";
import { buildImportedAsset, HOST_PACKAGE_VERSIONS } from "./analyzer";

export type NativeCategoryId =
  | "buttons"
  | "cards"
  | "inputs"
  | "dialogs"
  | "navigation"
  | "sidebars"
  | "forms"
  | "hero"
  | "pricing"
  | "dashboards"
  | "landing";

export interface NativeComponentDefinition {
  id: string;
  slug: string;
  name: string;
  category: NativeCategoryId;
  categoryLabel: string;
  description: string;
  tags: string[];
  code: string;
}

export const NATIVE_CATEGORIES: Array<{ id: "all" | NativeCategoryId; label: string }> = [
  { id: "all", label: "All" },
  { id: "buttons", label: "Buttons" },
  { id: "cards", label: "Cards" },
  { id: "inputs", label: "Inputs" },
  { id: "dialogs", label: "Dialogs" },
  { id: "navigation", label: "Navbars" },
  { id: "sidebars", label: "Sidebars" },
  { id: "forms", label: "Forms" },
  { id: "hero", label: "Hero Sections" },
  { id: "pricing", label: "Pricing Sections" },
  { id: "dashboards", label: "Dashboards" },
  { id: "landing", label: "Landing Blocks" },
];

export const NATIVE_COMPONENTS: NativeComponentDefinition[] = [
  {
    id: "harnex-shimmer-button",
    slug: "shimmer-cta-button",
    name: "Shimmer CTA Button",
    category: "buttons",
    categoryLabel: "Buttons",
    description: "Animated gradient-border CTA button adapted to your theme primary token.",
    tags: ["button", "cta", "shimmer", "motion"],
    code: `import React from "react";
import { ArrowRight, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ShimmerCtaButtonProps {
  label?: string;
  variant?: "primary" | "outline" | "glass";
  size?: "sm" | "md" | "lg";
  showIcon?: boolean;
}

export function ShimmerCtaButton({
  label = "Start Building",
  variant = "primary",
  size = "md",
  showIcon = true,
}: ShimmerCtaButtonProps) {
  const sizeCls =
    size === "sm" ? "px-3.5 py-1.5 text-xs" : size === "lg" ? "px-6 py-3 text-base" : "px-5 py-2.5 text-sm";
  const variantCls =
    variant === "outline"
      ? "border border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:border-[var(--primary)]"
      : variant === "glass"
        ? "border border-[var(--primary)]/30 bg-[var(--primary)]/15 text-[var(--foreground)] backdrop-blur-md hover:bg-[var(--primary)]/25"
        : "bg-[var(--primary)] text-[var(--primary-foreground)] shadow-lg hover:opacity-95";

  return (
    <div className="flex items-center justify-center p-4">
      <button
        type="button"
        className={cn(
          "group inline-flex items-center gap-2 rounded-full font-semibold transition-all duration-200 active:scale-[0.98]",
          sizeCls,
          variantCls,
        )}
      >
        {showIcon && <Sparkles className="size-4 opacity-90" />}
        <span>{label}</span>
        <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
      </button>
    </div>
  );
}
`,
  },
  {
    id: "harnex-segmented-buttons",
    slug: "segmented-pill-buttons",
    name: "Segmented Pill Switcher",
    category: "buttons",
    categoryLabel: "Buttons",
    description: "Interactive multi-option segmented button bar with active indicator.",
    tags: ["button", "tabs", "toggle", "pills"],
    code: `import React, { useState } from "react";
import { Layers, Sparkles, Zap } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SegmentedPillSwitcherProps {
  firstLabel?: string;
  secondLabel?: string;
  thirdLabel?: string;
  variant?: "pill" | "rounded";
}

export function SegmentedPillSwitcher({
  firstLabel = "Design",
  secondLabel = "Prototype",
  thirdLabel = "Publish",
  variant = "pill",
}: SegmentedPillSwitcherProps) {
  const [active, setActive] = useState(0);
  const items = [
    { label: firstLabel, icon: Layers },
    { label: secondLabel, icon: Sparkles },
    { label: thirdLabel, icon: Zap },
  ];
  return (
    <div className="flex items-center justify-center p-4">
      <div
        className={cn(
          "inline-flex items-center gap-1 border border-[var(--border)] bg-[var(--muted)] p-1",
          variant === "pill" ? "rounded-full" : "rounded-xl",
        )}
      >
        {items.map((item, idx) => {
          const Icon = item.icon;
          const isActive = active === idx;
          return (
            <button
              key={idx}
              type="button"
              onClick={() => setActive(idx)}
              className={cn(
                "inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold transition-all",
                variant === "pill" ? "rounded-full" : "rounded-lg",
                isActive
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)] shadow-sm"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
              )}
            >
              <Icon className="size-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
`,
  },
  {
    id: "harnex-metric-card",
    slug: "spotlight-metric-card",
    name: "Spotlight Metric Card",
    category: "cards",
    categoryLabel: "Cards",
    description: "Token-aware KPI card with trend badge, sparkline bar, and action link.",
    tags: ["card", "metric", "kpi", "analytics"],
    code: `import React from "react";
import { ArrowUpRight, TrendingUp } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SpotlightMetricCardProps {
  title?: string;
  value?: string;
  delta?: string;
  caption?: string;
  variant?: "elevated" | "bordered" | "accent";
}

export function SpotlightMetricCard({
  title = "Monthly Active Builders",
  value = "48,920",
  delta = "+24.8%",
  caption = "Compared to previous 30-day cycle",
  variant = "elevated",
}: SpotlightMetricCardProps) {
  const bars = [38, 52, 46, 68, 62, 84, 96];
  return (
    <div className="p-3">
      <div
        className={cn(
          "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-5 text-[var(--card-foreground)] transition-shadow",
          variant === "elevated" && "shadow-md",
          variant === "accent" && "border-[var(--primary)]/40 bg-[var(--primary)]/5",
        )}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-medium text-[var(--muted-foreground)]">{title}</p>
            <p className="mt-1.5 text-3xl font-bold tracking-tight">{value}</p>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--primary)]/15 px-2.5 py-1 text-xs font-semibold text-[var(--primary)]">
            <TrendingUp className="size-3.5" />
            {delta}
          </span>
        </div>
        <div className="mt-5 flex h-12 items-end gap-1.5">
          {bars.map((h, i) => (
            <div
              key={i}
              style={{ height: \`\${h}%\` }}
              className={cn(
                "flex-1 rounded-t-md transition-all",
                i === bars.length - 1 ? "bg-[var(--primary)]" : "bg-[var(--primary)]/25",
              )}
            />
          ))}
        </div>
        <div className="mt-4 flex items-center justify-between border-t border-[var(--border)] pt-3 text-xs text-[var(--muted-foreground)]">
          <span>{caption}</span>
          <span className="inline-flex items-center gap-1 font-semibold text-[var(--primary)]">
            Details <ArrowUpRight className="size-3.5" />
          </span>
        </div>
      </div>
    </div>
  );
}
`,
  },
  {
    id: "harnex-bento-card",
    slug: "bento-feature-card",
    name: "Interactive Bento Card",
    category: "cards",
    categoryLabel: "Cards",
    description: "Feature showcase card with status pill, checklist, and hover emphasis.",
    tags: ["card", "bento", "feature", "showcase"],
    code: `import React from "react";
import { CheckCircle2, Layers } from "lucide-react";

export interface InteractiveBentoCardProps {
  badge?: string;
  heading?: string;
  summary?: string;
  bulletOne?: string;
  bulletTwo?: string;
}

export function InteractiveBentoCard({
  badge = "Harnex Native",
  heading = "Zero-config Design Tokens",
  summary = "Components automatically adapt to your workspace palette, typography, and border radius.",
  bulletOne = "Works 100% offline with zero external keys",
  bulletTwo = "Type-safe prop editing in the Design panel",
}: InteractiveBentoCardProps) {
  return (
    <div className="p-3">
      <div className="group rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-6 text-[var(--card-foreground)] transition-all hover:border-[var(--primary)]/60">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)]/12 px-2.5 py-1 text-[11px] font-semibold text-[var(--primary)]">
            <Layers className="size-3.5" />
            {badge}
          </span>
          <span className="size-2 rounded-full bg-[var(--primary)]" />
        </div>
        <h3 className="mt-4 text-lg font-semibold tracking-tight">{heading}</h3>
        <p className="mt-1.5 text-sm leading-relaxed text-[var(--muted-foreground)]">{summary}</p>
        <ul className="mt-4 space-y-2 text-xs font-medium">
          <li className="flex items-center gap-2">
            <CheckCircle2 className="size-4 shrink-0 text-[var(--primary)]" />
            <span>{bulletOne}</span>
          </li>
          <li className="flex items-center gap-2">
            <CheckCircle2 className="size-4 shrink-0 text-[var(--primary)]" />
            <span>{bulletTwo}</span>
          </li>
        </ul>
      </div>
    </div>
  );
}
`,
  },
  {
    id: "harnex-command-input",
    slug: "command-search-input",
    name: "Command Search Input",
    category: "inputs",
    categoryLabel: "Inputs",
    description: "Keyboard-hinted search input with clear action and live query state.",
    tags: ["input", "search", "command", "filter"],
    code: `import React, { useState } from "react";
import { Command, Search, X } from "lucide-react";

export interface CommandSearchInputProps {
  placeholder?: string;
  shortcut?: string;
  helperText?: string;
}

export function CommandSearchInput({
  placeholder = "Search components, tokens, or pages…",
  shortcut = "K",
  helperText = "Press Enter to jump directly to the top match.",
}: CommandSearchInputProps) {
  const [val, setVal] = useState("");
  return (
    <div className="mx-auto w-full max-w-md space-y-1.5 p-4">
      <div className="flex h-11 items-center gap-2.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] px-3.5 text-[var(--card-foreground)] shadow-sm focus-within:border-[var(--primary)]">
        <Search className="size-4 shrink-0 text-[var(--muted-foreground)]" />
        <input
          value={val}
          onChange={(e) => setVal(e.target.value)}
          placeholder={placeholder}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[var(--muted-foreground)]"
        />
        {val ? (
          <button
            type="button"
            onClick={() => setVal("")}
            aria-label="Clear"
            className="rounded-md p-1 text-[var(--muted-foreground)] hover:bg-[var(--muted)]"
          >
            <X className="size-3.5" />
          </button>
        ) : (
          <kbd className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--muted)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--muted-foreground)]">
            <Command className="size-3" />
            {shortcut}
          </kbd>
        )}
      </div>
      <p className="px-1 text-xs text-[var(--muted-foreground)]">{helperText}</p>
    </div>
  );
}
`,
  },
  {
    id: "harnex-tag-input",
    slug: "multi-tag-token-input",
    name: "Multi-Tag Token Input",
    category: "inputs",
    categoryLabel: "Inputs",
    description: "Interactive tag/chip input field for skills, categories, or invitees.",
    tags: ["input", "tags", "chips", "form"],
    code: `import React, { useState } from "react";
import { Plus, X } from "lucide-react";

export interface MultiTagInputProps {
  label?: string;
  placeholder?: string;
}

export function MultiTagInput({
  label = "Component Tags",
  placeholder = "Add tag and press Enter…",
}: MultiTagInputProps) {
  const [tags, setTags] = useState(["React 18", "Tailwind", "Accessible"]);
  const [draft, setDraft] = useState("");
  const addTag = () => {
    const clean = draft.trim();
    if (clean && !tags.includes(clean)) setTags([...tags, clean]);
    setDraft("");
  };
  return (
    <div className="mx-auto w-full max-w-md space-y-2 p-4">
      <label className="block text-xs font-semibold text-[var(--foreground)]">{label}</label>
      <div className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-2">
        {tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex items-center gap-1 rounded-full bg-[var(--primary)]/15 px-2.5 py-1 text-xs font-medium text-[var(--primary)]"
          >
            {tag}
            <button
              type="button"
              onClick={() => setTags(tags.filter((t) => t !== tag))}
              className="rounded-full hover:opacity-75"
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
        <div className="flex min-w-[140px] flex-1 items-center gap-1">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addTag();
              }
            }}
            placeholder={placeholder}
            className="min-w-0 flex-1 bg-transparent px-1 py-1 text-xs text-[var(--foreground)] outline-none placeholder:text-[var(--muted-foreground)]"
          />
          <button
            type="button"
            onClick={addTag}
            className="rounded-md bg-[var(--muted)] p-1 text-[var(--foreground)] hover:bg-[var(--primary)] hover:text-[var(--primary-foreground)]"
          >
            <Plus className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
`,
  },
  {
    id: "harnex-confirm-dialog",
    slug: "action-confirm-dialog",
    name: "Action Confirm Dialog",
    category: "dialogs",
    categoryLabel: "Dialogs",
    description: "Accessible inline & triggerable modal dialog card with confirm/cancel state.",
    tags: ["dialog", "modal", "confirm", "overlay"],
    code: `import React, { useState } from "react";
import { AlertCircle, CheckCircle2, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ActionConfirmDialogProps {
  title?: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "default" | "destructive";
}

export function ActionConfirmDialog({
  title = "Publish Production Release?",
  description = "Your updated layout, design tokens, and components will be deployed to all visitors.",
  confirmLabel = "Publish Now",
  cancelLabel = "Cancel",
  variant = "default",
}: ActionConfirmDialogProps) {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <div className="flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-6 text-[var(--card-foreground)] shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              className={cn(
                "grid size-9 place-items-center rounded-full",
                variant === "destructive"
                  ? "bg-[var(--destructive)]/15 text-[var(--destructive)]"
                  : "bg-[var(--primary)]/15 text-[var(--primary)]",
              )}
            >
              {confirmed ? <CheckCircle2 className="size-5" /> : <AlertCircle className="size-5" />}
            </span>
            <h3 className="text-base font-semibold">{confirmed ? "Release Scheduled" : title}</h3>
          </div>
          <button
            type="button"
            onClick={() => setConfirmed(false)}
            aria-label="Reset dialog"
            className="rounded-lg p-1 text-[var(--muted-foreground)] hover:bg-[var(--muted)]"
          >
            <X className="size-4" />
          </button>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-[var(--muted-foreground)]">
          {confirmed ? "Your changes are queued cleanly without overwriting existing assets." : description}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setConfirmed(false)}
            className="rounded-full border border-[var(--border)] px-4 py-2 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={() => setConfirmed(true)}
            className={cn(
              "rounded-full px-4 py-2 text-xs font-semibold transition-opacity hover:opacity-90",
              variant === "destructive"
                ? "bg-[var(--destructive)] text-[var(--destructive-foreground)]"
                : "bg-[var(--primary)] text-[var(--primary-foreground)]",
            )}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
`,
  },
  {
    id: "harnex-glass-navbar",
    slug: "glass-floating-navbar",
    name: "Glass Floating Navbar",
    category: "navigation",
    categoryLabel: "Navbars",
    description: "Responsive navigation bar with brand mark, links, mobile menu toggle, and CTA.",
    tags: ["navbar", "header", "navigation", "menu"],
    code: `import React, { useState } from "react";
import { Menu, Sparkles, X } from "lucide-react";

export interface GlassFloatingNavbarProps {
  brand?: string;
  ctaLabel?: string;
  variant?: "floating" | "full";
}

export function GlassFloatingNavbar({
  brand = "Harnex",
  ctaLabel = "Get Started",
  variant = "floating",
}: GlassFloatingNavbarProps) {
  const [open, setOpen] = useState(false);
  const links = ["Features", "Components", "Pricing", "Docs"];
  return (
    <header className={variant === "floating" ? "p-3" : ""}>
      <nav className="mx-auto flex max-w-5xl items-center justify-between gap-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)]/90 px-4 py-3 text-[var(--card-foreground)] backdrop-blur-md">
        <div className="flex items-center gap-2 font-bold tracking-tight">
          <span className="grid size-8 place-items-center rounded-lg bg-[var(--primary)] text-[var(--primary-foreground)]">
            <Sparkles className="size-4" />
          </span>
          <span>{brand}</span>
        </div>
        <div className="hidden items-center gap-6 text-sm font-medium text-[var(--muted-foreground)] md:flex">
          {links.map((l) => (
            <a key={l} href="#top" className="transition-colors hover:text-[var(--foreground)]">
              {l}
            </a>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="rounded-full bg-[var(--primary)] px-4 py-1.5 text-xs font-semibold text-[var(--primary-foreground)]"
          >
            {ctaLabel}
          </button>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-label="Toggle menu"
            className="rounded-lg p-1.5 text-[var(--foreground)] md:hidden"
          >
            {open ? <X className="size-4" /> : <Menu className="size-4" />}
          </button>
        </div>
      </nav>
      {open && (
        <div className="mt-2 flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-3 text-sm md:hidden">
          {links.map((l) => (
            <a key={l} href="#top" className="rounded-lg px-2 py-1.5 hover:bg-[var(--muted)]">
              {l}
            </a>
          ))}
        </div>
      )}
    </header>
  );
}
`,
  },
  {
    id: "harnex-workspace-sidebar",
    slug: "collapsible-workspace-sidebar",
    name: "Workspace Sidebar",
    category: "sidebars",
    categoryLabel: "Sidebars",
    description: "Collapsible app sidebar with section links, badges, and profile footer.",
    tags: ["sidebar", "navigation", "workspace", "dashboard"],
    code: `import React, { useState } from "react";
import { BarChart3, ChevronLeft, FolderKanban, Home, Settings, Users } from "lucide-react";
import { cn } from "@/lib/utils";

export interface WorkspaceSidebarProps {
  workspaceName?: string;
  planLabel?: string;
}

export function WorkspaceSidebar({
  workspaceName = "Harnex Cloud",
  planLabel = "Pro Team",
}: WorkspaceSidebarProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [active, setActive] = useState("Overview");
  const nav = [
    { label: "Overview", icon: Home },
    { label: "Projects", icon: FolderKanban, badge: "12" },
    { label: "Analytics", icon: BarChart3 },
    { label: "Team", icon: Users },
    { label: "Settings", icon: Settings },
  ];
  return (
    <div className="p-3">
      <aside
        className={cn(
          "flex flex-col justify-between rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-3 text-[var(--card-foreground)] transition-all",
          collapsed ? "w-16" : "w-64",
        )}
      >
        <div>
          <div className="flex items-center justify-between gap-2 px-1 pb-3">
            {!collapsed && (
              <div className="min-w-0">
                <p className="truncate text-sm font-bold">{workspaceName}</p>
                <p className="text-[11px] text-[var(--muted-foreground)]">{planLabel}</p>
              </div>
            )}
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              aria-label="Toggle sidebar"
              className="rounded-lg border border-[var(--border)] p-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              <ChevronLeft className={cn("size-3.5 transition-transform", collapsed && "rotate-180")} />
            </button>
          </div>
          <nav className="space-y-1">
            {nav.map((item) => {
              const Icon = item.icon;
              const isAct = active === item.label;
              return (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => setActive(item.label)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors",
                    isAct
                      ? "bg-[var(--primary)]/15 font-semibold text-[var(--primary)]"
                      : "text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]",
                  )}
                >
                  <Icon className="size-4 shrink-0" />
                  {!collapsed && <span className="flex-1 text-left">{item.label}</span>}
                  {!collapsed && item.badge && (
                    <span className="rounded-full bg-[var(--muted)] px-1.5 py-0.5 text-[10px]">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </aside>
    </div>
  );
}
`,
  },
  {
    id: "harnex-waitlist-form",
    slug: "newsletter-waitlist-form",
    name: "Waitlist Capture Form",
    category: "forms",
    categoryLabel: "Forms",
    description: "Validated email capture form with instant confirmation state.",
    tags: ["form", "email", "newsletter", "waitlist"],
    code: `import React, { useState } from "react";
import { CheckCircle2, Mail } from "lucide-react";

export interface WaitlistFormProps {
  heading?: string;
  subtitle?: string;
  buttonText?: string;
}

export function WaitlistForm({
  heading = "Get early product drops",
  subtitle = "Weekly component templates, design systems, and engineering notes.",
  buttonText = "Join Waitlist",
}: WaitlistFormProps) {
  const [email, setEmail] = useState("");
  const [submitted, setSubmitted] = useState(false);
  return (
    <div className="mx-auto max-w-lg p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (email.includes("@")) setSubmitted(true);
        }}
        className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-6 text-[var(--card-foreground)]"
      >
        <h3 className="text-lg font-semibold">{heading}</h3>
        <p className="mt-1 text-sm text-[var(--muted-foreground)]">{subtitle}</p>
        {submitted ? (
          <div className="mt-4 flex items-center gap-2 rounded-xl bg-[var(--primary)]/15 px-3.5 py-2.5 text-sm font-medium text-[var(--primary)]">
            <CheckCircle2 className="size-4" />
            <span>Subscribed {email}</span>
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <div className="flex flex-1 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--background)] px-3.5 py-2">
              <Mail className="size-4 text-[var(--muted-foreground)]" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="min-w-0 flex-1 bg-transparent text-sm outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-full bg-[var(--primary)] px-5 py-2 text-sm font-semibold text-[var(--primary-foreground)] hover:opacity-90"
            >
              {buttonText}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}
`,
  },
  {
    id: "harnex-signin-form",
    slug: "modern-signin-form",
    name: "Modern Sign-In Form",
    category: "forms",
    categoryLabel: "Forms",
    description: "Clean email/password authentication card with show-password toggle.",
    tags: ["form", "auth", "login", "signin"],
    code: `import React, { useState } from "react";
import { Lock, Mail } from "lucide-react";

export interface ModernSignInFormProps {
  title?: string;
  subtitle?: string;
  submitLabel?: string;
}

export function ModernSignInForm({
  title = "Welcome back",
  subtitle = "Sign in to your workspace account",
  submitLabel = "Sign In",
}: ModernSignInFormProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  return (
    <div className="mx-auto max-w-sm p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setDone(true);
        }}
        className="space-y-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-6 text-[var(--card-foreground)] shadow-lg"
      >
        <div>
          <h3 className="text-xl font-bold">{title}</h3>
          <p className="text-xs text-[var(--muted-foreground)]">{subtitle}</p>
        </div>
        <div className="space-y-2.5">
          <label className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2">
            <Mail className="size-4 text-[var(--muted-foreground)]" />
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@domain.com"
              className="w-full bg-transparent text-sm outline-none"
            />
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2">
            <Lock className="size-4 text-[var(--muted-foreground)]" />
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
              className="w-full bg-transparent text-sm outline-none"
            />
          </label>
        </div>
        <button
          type="submit"
          className="w-full rounded-full bg-[var(--primary)] py-2.5 text-sm font-semibold text-[var(--primary-foreground)]"
        >
          {done ? "Signed In" : submitLabel}
        </button>
      </form>
    </div>
  );
}
`,
  },
  {
    id: "harnex-split-hero",
    slug: "split-saas-hero",
    name: "Split SaaS Hero",
    category: "hero",
    categoryLabel: "Hero Sections",
    description: "Two-column product hero with badge, dual CTAs, and live metric preview card.",
    tags: ["hero", "landing", "saas", "cta"],
    code: `import React from "react";
import { ArrowRight, Play, Sparkles } from "lucide-react";

export interface SplitSaasHeroProps {
  eyebrow?: string;
  headline?: string;
  description?: string;
  primaryCta?: string;
  secondaryCta?: string;
}

export function SplitSaasHero({
  eyebrow = "Harnex Native System",
  headline = "Ship polished interfaces without API key friction.",
  description = "Compose production React sections, customize design tokens visually, and export clean code directly from Studio.",
  primaryCta = "Launch Studio",
  secondaryCta = "Explore Blocks",
}: SplitSaasHeroProps) {
  return (
    <section className="mx-auto grid max-w-6xl items-center gap-8 px-6 py-12 md:grid-cols-2">
      <div className="space-y-5">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--primary)]/30 bg-[var(--primary)]/10 px-3 py-1 text-xs font-semibold text-[var(--primary)]">
          <Sparkles className="size-3.5" />
          {eyebrow}
        </span>
        <h1 className="text-4xl font-bold tracking-tight text-[var(--foreground)] md:text-5xl">{headline}</h1>
        <p className="text-base leading-relaxed text-[var(--muted-foreground)]">{description}</p>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-full bg-[var(--primary)] px-6 py-3 text-sm font-semibold text-[var(--primary-foreground)] shadow-lg"
          >
            <span>{primaryCta}</span>
            <ArrowRight className="size-4" />
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--card)] px-6 py-3 text-sm font-semibold text-[var(--foreground)]"
          >
            <Play className="size-4" />
            <span>{secondaryCta}</span>
          </button>
        </div>
      </div>
      <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-6 shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--border)] pb-3 text-xs text-[var(--muted-foreground)]">
          <span>Studio Live Token Preview</span>
          <span className="rounded-full bg-[var(--primary)]/15 px-2 py-0.5 font-semibold text-[var(--primary)]">
            Synced
          </span>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3">
          <div className="rounded-xl bg-[var(--muted)] p-4">
            <p className="text-xs text-[var(--muted-foreground)]">Components</p>
            <p className="mt-1 text-2xl font-bold text-[var(--foreground)]">100% Ready</p>
          </div>
          <div className="rounded-xl bg-[var(--primary)]/12 p-4">
            <p className="text-xs text-[var(--primary)]">Bundle</p>
            <p className="mt-1 text-2xl font-bold text-[var(--foreground)]">Zero Keys</p>
          </div>
        </div>
      </div>
    </section>
  );
}
`,
  },
  {
    id: "harnex-centered-hero",
    slug: "centered-gradient-hero",
    name: "Centered Aura Hero",
    category: "hero",
    categoryLabel: "Hero Sections",
    description: "Full-width centered hero section with soft primary glow and trust strip.",
    tags: ["hero", "centered", "gradient", "banner"],
    code: `import React from "react";
import { ArrowRight, ShieldCheck } from "lucide-react";

export interface CenteredAuraHeroProps {
  badge?: string;
  title?: string;
  subtitle?: string;
  ctaText?: string;
}

export function CenteredAuraHero({
  badge = "Built-in Component Engine",
  title = "Design fast. Export clean React.",
  subtitle = "Every block adapts automatically to your theme colors, font stack, and spacing scale.",
  ctaText = "Start Designing",
}: CenteredAuraHeroProps) {
  return (
    <section className="relative overflow-hidden px-6 py-16 text-center">
      <div className="mx-auto max-w-3xl space-y-5">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--card)] px-3.5 py-1 text-xs font-medium text-[var(--foreground)]">
          <ShieldCheck className="size-3.5 text-[var(--primary)]" />
          {badge}
        </span>
        <h1 className="text-4xl font-extrabold tracking-tight text-[var(--foreground)] md:text-5xl">{title}</h1>
        <p className="mx-auto max-w-2xl text-base text-[var(--muted-foreground)]">{subtitle}</p>
        <div className="pt-2">
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-full bg-[var(--primary)] px-7 py-3 text-sm font-semibold text-[var(--primary-foreground)] shadow-lg"
          >
            <span>{ctaText}</span>
            <ArrowRight className="size-4" />
          </button>
        </div>
      </div>
    </section>
  );
}
`,
  },
  {
    id: "harnex-pricing-grid",
    slug: "three-tier-pricing-grid",
    name: "Three-Tier Pricing Grid",
    category: "pricing",
    categoryLabel: "Pricing Sections",
    description: "Interactive monthly/annual billing toggle with 3 responsive pricing cards.",
    tags: ["pricing", "tiers", "billing", "saas"],
    code: `import React, { useState } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ThreeTierPricingProps {
  heading?: string;
  subheading?: string;
}

export function ThreeTierPricingGrid({
  heading = "Simple, predictable pricing",
  subheading = "Start free with Harnex Native and scale when your team grows.",
}: ThreeTierPricingProps) {
  const [annual, setAnnual] = useState(true);
  const tiers = [
    {
      name: "Starter",
      price: annual ? "$0" : "$0",
      desc: "All native components & local export",
      features: ["Native component library", "Design token sync", "HTML & React export"],
      featured: false,
    },
    {
      name: "Pro Studio",
      price: annual ? "$19" : "$24",
      desc: "For product designers & engineers",
      features: ["Unlimited Studio projects", "21st.dev & open-source import", "Priority diagnostics"],
      featured: true,
    },
    {
      name: "Enterprise",
      price: annual ? "$79" : "$99",
      desc: "Shared team registries & SSO",
      features: ["Private component registries", "Custom design tokens", "Dedicated SLA"],
      featured: false,
    },
  ];
  return (
    <section className="mx-auto max-w-6xl px-6 py-12">
      <div className="text-center">
        <h2 className="text-3xl font-bold text-[var(--foreground)]">{heading}</h2>
        <p className="mt-2 text-sm text-[var(--muted-foreground)]">{subheading}</p>
        <div className="mt-5 inline-flex rounded-full border border-[var(--border)] bg-[var(--muted)] p-1 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setAnnual(false)}
            className={cn("rounded-full px-3.5 py-1", !annual && "bg-[var(--card)] text-[var(--foreground)] shadow-sm")}
          >
            Monthly
          </button>
          <button
            type="button"
            onClick={() => setAnnual(true)}
            className={cn("rounded-full px-3.5 py-1", annual && "bg-[var(--primary)] text-[var(--primary-foreground)]")}
          >
            Annual (Save 20%)
          </button>
        </div>
      </div>
      <div className="mt-8 grid gap-5 md:grid-cols-3">
        {tiers.map((tier) => (
          <div
            key={tier.name}
            className={cn(
              "flex flex-col justify-between rounded-[var(--radius)] border p-6",
              tier.featured
                ? "border-[var(--primary)] bg-[var(--card)] shadow-xl"
                : "border-[var(--border)] bg-[var(--card)]",
            )}
          >
            <div>
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-bold">{tier.name}</h3>
                {tier.featured && (
                  <span className="rounded-full bg-[var(--primary)]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--primary)]">
                    Popular
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-[var(--muted-foreground)]">{tier.desc}</p>
              <p className="mt-4 text-3xl font-extrabold">
                {tier.price}
                <span className="text-xs font-normal text-[var(--muted-foreground)]">/mo</span>
              </p>
              <ul className="mt-5 space-y-2 text-xs">
                {tier.features.map((f) => (
                  <li key={f} className="flex items-center gap-2">
                    <Check className="size-3.5 text-[var(--primary)]" />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>
            </div>
            <button
              type="button"
              className={cn(
                "mt-6 w-full rounded-full py-2.5 text-xs font-semibold",
                tier.featured
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "border border-[var(--border)] bg-[var(--muted)] text-[var(--foreground)]",
              )}
            >
              Choose {tier.name}
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
`,
  },
  {
    id: "harnex-kpi-dashboard",
    slug: "analytics-kpi-dashboard",
    name: "KPI Analytics Dashboard",
    category: "dashboards",
    categoryLabel: "Dashboards",
    description: "Responsive 4-card metrics strip plus activity summary table.",
    tags: ["dashboard", "kpi", "analytics", "table"],
    code: `import React from "react";
import { Activity, ArrowUpRight, DollarSign, Layers, Users } from "lucide-react";

export interface KpiDashboardProps {
  title?: string;
  timeframe?: string;
}

export function KpiAnalyticsDashboard({
  title = "Workspace Overview",
  timeframe = "Last 30 days",
}: KpiDashboardProps) {
  const stats = [
    { label: "Total Revenue", val: "$64,280", change: "+18.2%", icon: DollarSign },
    { label: "Active Users", val: "12,410", change: "+9.4%", icon: Users },
    { label: "Published Pages", val: "1,842", change: "+31.0%", icon: Layers },
    { label: "Uptime", val: "99.98%", change: "Healthy", icon: Activity },
  ];
  return (
    <section className="mx-auto max-w-6xl space-y-4 p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold text-[var(--foreground)]">{title}</h2>
        <span className="rounded-full border border-[var(--border)] bg-[var(--card)] px-3 py-1 text-xs text-[var(--muted-foreground)]">
          {timeframe}
        </span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((s) => {
          const Icon = s.icon;
          return (
            <div
              key={s.label}
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-4 text-[var(--card-foreground)]"
            >
              <div className="flex items-center justify-between text-xs text-[var(--muted-foreground)]">
                <span>{s.label}</span>
                <Icon className="size-4 text-[var(--primary)]" />
              </div>
              <p className="mt-2 text-2xl font-bold">{s.val}</p>
              <p className="mt-1 inline-flex items-center gap-0.5 text-xs font-semibold text-[var(--primary)]">
                {s.change} <ArrowUpRight className="size-3" />
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
}
`,
  },
  {
    id: "harnex-testimonials-block",
    slug: "social-proof-testimonials",
    name: "Testimonials Grid",
    category: "landing",
    categoryLabel: "Landing Blocks",
    description: "Three-column customer quote cards with star ratings and role attribution.",
    tags: ["landing", "testimonials", "reviews", "social-proof"],
    code: `import React from "react";
import { Star } from "lucide-react";

export interface TestimonialsGridProps {
  heading?: string;
}

export function TestimonialsGrid({ heading = "Loved by product teams" }: TestimonialsGridProps) {
  const quotes = [
    {
      name: "Sofia Alvarez",
      role: "Design Lead, Northstar",
      quote: "The native component library got our marketing site live in one afternoon with zero setup.",
    },
    {
      name: "Marcus Chen",
      role: "Staff Engineer, LatticeFlow",
      quote: "Token-synced previews mean every imported block matches our brand out of the box.",
    },
    {
      name: "Hannah Lindqvist",
      role: "Founder, Atelier UI",
      quote: "Clean React exports without locking us into proprietary runtime dependencies.",
    },
  ];
  return (
    <section className="mx-auto max-w-6xl px-6 py-10">
      <h2 className="text-center text-2xl font-bold text-[var(--foreground)]">{heading}</h2>
      <div className="mt-6 grid gap-4 md:grid-cols-3">
        {quotes.map((q) => (
          <div
            key={q.name}
            className="flex flex-col justify-between rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-5"
          >
            <div>
              <div className="flex gap-0.5 text-[var(--primary)]">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Star key={i} className="size-3.5 fill-current" />
                ))}
              </div>
              <p className="mt-3 text-sm leading-relaxed text-[var(--foreground)]">"{q.quote}"</p>
            </div>
            <div className="mt-4 border-t border-[var(--border)] pt-3">
              <p className="text-xs font-semibold">{q.name}</p>
              <p className="text-[11px] text-[var(--muted-foreground)]">{q.role}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
`,
  },
  {
    id: "harnex-faq-accordion",
    slug: "faq-accordion-block",
    name: "FAQ Accordion Block",
    category: "landing",
    categoryLabel: "Landing Blocks",
    description: "Interactive expandable FAQ section for landing pages and docs.",
    tags: ["landing", "faq", "accordion", "help"],
    code: `import React, { useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export interface FaqAccordionProps {
  heading?: string;
}

export function FaqAccordionBlock({ heading = "Frequently Asked Questions" }: FaqAccordionProps) {
  const [openIdx, setOpenIdx] = useState<number | null>(0);
  const items = [
    {
      q: "Do Harnex Native components require an API key?",
      a: "No. Every native component works immediately offline and requires zero external credentials.",
    },
    {
      q: "Can I still import external 21st.dev or open-source components?",
      a: "Yes. Centralized server-side 21st.dev integration and public shadcn registries work seamlessly alongside native blocks.",
    },
    {
      q: "Will inserting a component overwrite my existing files?",
      a: "Never. Harnex Studio checks existing project assets and creates safe versioned imports when code differs.",
    },
  ];
  return (
    <section className="mx-auto max-w-3xl px-6 py-10">
      <h2 className="text-center text-2xl font-bold text-[var(--foreground)]">{heading}</h2>
      <div className="mt-6 space-y-2">
        {items.map((item, idx) => {
          const isOpen = openIdx === idx;
          return (
            <div key={item.q} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)]">
              <button
                type="button"
                onClick={() => setOpenIdx(isOpen ? null : idx)}
                className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left text-sm font-semibold"
              >
                <span>{item.q}</span>
                <ChevronDown className={cn("size-4 shrink-0 transition-transform", isOpen && "rotate-180")} />
              </button>
              {isOpen && <p className="px-4 pb-4 text-sm text-[var(--muted-foreground)]">{item.a}</p>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
`,
  },
  {
    id: "harnex-footer-block",
    slug: "multi-column-saas-footer",
    name: "Multi-Column SaaS Footer",
    category: "landing",
    categoryLabel: "Landing Blocks",
    description: "Structured site footer with brand summary, 3 link columns, and copyright.",
    tags: ["landing", "footer", "links", "navigation"],
    code: `import React from "react";
import { Sparkles } from "lucide-react";

export interface MultiColumnFooterProps {
  brand?: string;
  tagline?: string;
  copyright?: string;
}

export function MultiColumnSaaSFooter({
  brand = "Harnex Studio",
  tagline = "Design-token-aware visual UI architecture.",
  copyright = "© 2026 Harnex Studio. All rights reserved.",
}: MultiColumnFooterProps) {
  const cols = [
    { title: "Product", links: ["Components", "Design Tokens", "Live Canvas", "Export"] },
    { title: "Sources", links: ["Harnex Native", "21st.dev MCP", "Open Source", "SVGL"] },
    { title: "Resources", links: ["Documentation", "Changelog", "Security", "Status"] },
  ];
  return (
    <footer className="border-t border-[var(--border)] bg-[var(--card)] px-6 py-10 text-[var(--card-foreground)]">
      <div className="mx-auto grid max-w-6xl gap-8 md:grid-cols-4">
        <div className="space-y-2">
          <div className="flex items-center gap-2 font-bold">
            <Sparkles className="size-4 text-[var(--primary)]" />
            <span>{brand}</span>
          </div>
          <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">{tagline}</p>
        </div>
        {cols.map((col) => (
          <div key={col.title}>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
              {col.title}
            </h4>
            <ul className="mt-3 space-y-2 text-xs">
              {col.links.map((l) => (
                <li key={l}>
                  <a href="#top" className="text-[var(--foreground)]/80 hover:text-[var(--primary)]">
                    {l}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="mx-auto mt-8 max-w-6xl border-t border-[var(--border)] pt-5 text-xs text-[var(--muted-foreground)]">
        {copyright}
      </div>
    </footer>
  );
}
`,
  },
];

const builtNativeCache = new Map<string, ReturnType<typeof buildImportedAsset>>();

export function getNativeComponentBuilt(
  def: NativeComponentDefinition,
  hostDeps?: Record<string, string>,
): ReturnType<typeof buildImportedAsset> {
  if (!hostDeps) {
    const cached = builtNativeCache.get(def.id);
    if (cached) return cached;
  }
  const built = buildImportedAsset({
    id: def.id,
    source: "harnex-native",
    ref: `harnex/${def.slug}`,
    name: def.name,
    description: def.description,
    author: "Harnex Studio",
    category: def.category,
    license: "MIT (Harnex Native)",
    files: [
      {
        path: `components/harnex/${def.slug}.tsx`,
        content: def.code,
        role: "component",
      },
    ],
    installedHostMap: hostDeps ?? HOST_PACKAGE_VERSIONS,
  });
  if (!hostDeps) builtNativeCache.set(def.id, built);
  return built;
}

export function searchNativeCatalog(params: {
  query?: string;
  category?: string;
  limit?: number;
}): NativeComponentDefinition[] {
  const q = (params.query ?? "").trim().toLowerCase();
  const cat = (params.category ?? "all").trim().toLowerCase();
  const filtered = NATIVE_COMPONENTS.filter((item) => {
    if (cat && cat !== "all" && item.category !== cat) return false;
    if (!q) return true;
    return `${item.name} ${item.description} ${item.categoryLabel} ${item.tags.join(" ")}`
      .toLowerCase()
      .includes(q);
  });
  return params.limit ? filtered.slice(0, params.limit) : filtered;
}
