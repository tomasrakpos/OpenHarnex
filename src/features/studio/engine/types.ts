// Harnex Studio — document model types.
//
// The engine layer (everything under `engine/`) is framework-agnostic: no
// React, no DOM access. The UI can be redesigned completely without touching
// these files.

export const BREAKPOINTS = ["base", "tablet", "mobile"] as const;
export type Breakpoint = (typeof BREAKPOINTS)[number];

export const STYLE_STATES = [
  "default",
  "hover",
  "active",
  "focus",
  "focusVisible",
  "disabled",
  "selected",
  "expanded",
  "collapsed",
  "loading",
  "error",
  "success",
] as const;
export type StyleState = (typeof STYLE_STATES)[number];

/** CSS declarations keyed by kebab-case property name. */
export type StyleDecl = Record<string, string>;

/** styles[breakpoint][state] = declarations. Desktop-first cascade: base → tablet → mobile. */
export type NodeStyles = Partial<Record<Breakpoint, Partial<Record<StyleState, StyleDecl>>>>;

export type AnimationPreset =
  | "none"
  | "fade"
  | "slide-up"
  | "slide-down"
  | "slide-left"
  | "slide-right"
  | "scale"
  | "rotate"
  | "blur"
  | "custom";

export type AnimationTrigger = "load" | "inView" | "hover" | "click";

export interface Keyframe {
  /** 0–100 */
  offset: number;
  opacity?: number;
  x?: number;
  y?: number;
  scale?: number;
  rotate?: number;
  blur?: number;
}

export interface NodeAnimation {
  preset: AnimationPreset;
  trigger: AnimationTrigger;
  duration: number;
  delay: number;
  easing: string;
  /** 0 = infinite */
  iterations: number;
  direction: "normal" | "reverse" | "alternate" | "alternate-reverse";
  /** Travel distance for slide presets (px). */
  distance: number;
  /** Delay added per child (ms). 0 disables staggering. */
  stagger: number;
  keyframes?: Keyframe[];
}

export type ResponsiveHidden = Partial<Record<Breakpoint, boolean>>;

/** Per-node icon appearance, emitted as CSS on the node's svg(s). */
export interface IconStyle {
  /** Pixel size (8–96). */
  size?: number;
  /** CSS color (currentColor-friendly; var() allowed). */
  color?: string;
  /** Stroke width for stroke-based sets (0.25–8). */
  strokeWidth?: number;
  /** Rotation in degrees (-180–180). */
  rotate?: number;
  flipH?: boolean;
  flipV?: boolean;
  /** Container padding in px (0–32). */
  pad?: number;
  /** Container background CSS color. */
  bg?: string;
  /** Container corner radius in px (0–48). */
  radius?: number;
}

/** User-uploaded SVG icon, stored document-level and reused by key. */
export interface CustomIcon {
  id: string;
  name: string;
  /** Sanitized inline SVG markup (root <svg> stripped of unsafe content). */
  svg: string;
  createdAt: number;
}

export interface StudioNode {
  id: string;
  type: string;
  name: string;
  parent: string | null;
  children: string[];
  props: Record<string, unknown>;
  styles: NodeStyles;
  /** Editor-only hide: excluded from canvas and export. */
  hidden?: boolean;
  locked?: boolean;
  responsiveHidden?: ResponsiveHidden;
  animation?: NodeAnimation;
  /** Extra HTML attributes (validated names only). */
  attributes?: Record<string, string>;
  /** Extra CSS classes added on export (validated). */
  classes?: string[];
  /** Custom CSS variables applied on the node (validated, --name keys only). */
  cssVars?: Record<string, string>;
  /** Icon appearance for icon-bearing nodes (universal styling). */
  iconStyle?: IconStyle;
}

export interface DocumentSettings {
  title: string;
  /** Max-width (px) for the tablet range. */
  tabletMax: number;
  /** Max-width (px) for the mobile range. */
  mobileMax: number;
  /** User CSS appended to the page (sanitized). */
  customCss: string;
  /** User JS: only ever executed inside the sandboxed preview / exported file. */
  customJs: string;
  bodyBackground: string;
  fontFamily: string;
}

export type ImportedPropType = "string" | "number" | "boolean" | "color" | "select" | "textarea" | "url";

export interface ImportedPropDef {
  key: string;
  label: string;
  type: ImportedPropType;
  defaultValue?: unknown;
  options?: string[];
  description?: string;
}

export interface ImportedComponentFile {
  path: string;
  content: string;
  role: "component" | "demo" | "style" | "util";
}

export interface ImportedComponentAsset {
  id: string;
  source: "harnex-native" | "shadcn-url" | "svgl" | "manual";
  ref: string;
  name: string;
  description?: string;
  author?: string;
  category?: string;
  url?: string;
  license?: string;
  files: ImportedComponentFile[];
  entryPath: string;
  demoPath?: string;
  dependencies: Record<string, string>;
  registryDependencies: string[];
  cssVars?: Record<string, string>;
  customCss?: string;
  propSchema: ImportedPropDef[];
  variants?: string[];
  installedAt: number;
}

export interface StudioDocument {
  version: 1;
  id: string;
  name: string;
  rootId: string;
  nodes: Record<string, StudioNode>;
  settings: DocumentSettings;
  externalComponents?: Record<string, ImportedComponentAsset>;
  /** Design tokens — emitted as engine-reserved --hs-tok-* CSS variables. */
  tokens?: DesignToken[];
  /** User-uploaded custom SVG icons, referenced by "custom:<id>" keys. */
  customIcons?: CustomIcon[];
  createdAt: number;
  updatedAt: number;
}

export const TOKEN_KINDS = ["color", "fontFamily", "fontSize", "spacing", "radius", "shadow", "border"] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];

export interface DesignToken {
  id: string;
  /** Human-facing name, e.g. "brand-primary". Drives the CSS variable slug. */
  name: string;
  kind: TokenKind;
  /** Raw CSS value, e.g. "#5a45f2", "16px", "0 4px 12px rgba(0,0,0,.1)". */
  value: string;
  /** Engine-reserved variable name, e.g. "--hs-tok-brand-primary". */
  varName: string;
}

/** Portable subtree: used for templates, clipboard, saved components and AI inserts. */
export interface NodeSpec {
  type: string;
  name?: string;
  props?: Record<string, unknown>;
  styles?: NodeStyles;
  animation?: NodeAnimation;
  responsiveHidden?: ResponsiveHidden;
  attributes?: Record<string, string>;
  classes?: string[];
  cssVars?: Record<string, string>;
  iconStyle?: IconStyle;
  children?: NodeSpec[];
}
