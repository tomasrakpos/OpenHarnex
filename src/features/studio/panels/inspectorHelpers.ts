// Pure helpers for the Design inspector — no React, no DOM, fully unit-testable.

import type { StudioDocument, StudioNode } from "../engine/types";

export interface Crumb {
  id: string;
  name: string;
  type: string;
}

/** Root → node ancestor chain (inclusive), for inspector breadcrumbs. */
export function breadcrumbPath(doc: StudioDocument, id: string): Crumb[] {
  const chain: Crumb[] = [];
  let current: StudioNode | undefined = doc.nodes[id];
  let guard = 0;
  while (current && guard++ < 512) {
    chain.push({ id: current.id, name: current.name, type: current.type });
    current = current.parent ? doc.nodes[current.parent] : undefined;
  }
  return chain.reverse();
}

export type A11yCode =
  | "img.missingAlt"
  | "video.missingLabel"
  | "control.missingName"
  | "form.missingLabel"
  | "heading.empty"
  | "attr.positiveTabindex"
  | "attr.interactiveRoleNoName";

export interface A11yIssue {
  code: A11yCode;
  level: "error" | "warning";
}

const INTERACTIVE_ROLES = new Set(["button", "link", "checkbox", "radio", "switch", "menuitem", "tab", "textbox", "combobox", "slider"]);

function attr(node: StudioNode, name: string): string {
  return (node.attributes?.[name] ?? "").trim();
}

function strProp(node: StudioNode, key: string): string {
  const v = node.props[key];
  return typeof v === "string" ? v.trim() : "";
}

function hasTextContent(doc: StudioDocument, node: StudioNode): boolean {
  if (strProp(node, "text") || strProp(node, "label") || strProp(node, "title")) return true;
  return node.children.some((id) => {
    const child = doc.nodes[id];
    return !!child && (strProp(child, "text") || child.children.length > 0);
  });
}

/**
 * Static accessibility audit for one node. Returns issue codes the inspector
 * renders with localized messages. Deliberately conservative: only clear,
 * actionable violations are reported.
 */
export function a11yIssues(doc: StudioDocument, node: StudioNode): A11yIssue[] {
  const issues: A11yIssue[] = [];
  const ariaLabel = attr(node, "aria-label");
  const named = ariaLabel.length > 0;

  if (node.type === "image" && !strProp(node, "alt") && !named) {
    issues.push({ code: "img.missingAlt", level: "error" });
  }
  if (node.type === "video" && !strProp(node, "title") && !named) {
    issues.push({ code: "video.missingLabel", level: "warning" });
  }
  if ((node.type === "button" || node.type === "link") && !hasTextContent(doc, node) && !named && !attr(node, "title")) {
    issues.push({ code: "control.missingName", level: "error" });
  }
  if ((node.type === "input" || node.type === "textarea") && !strProp(node, "placeholder") && !strProp(node, "label") && !named) {
    issues.push({ code: "form.missingLabel", level: "warning" });
  }
  if (node.type === "heading" && !strProp(node, "text")) {
    issues.push({ code: "heading.empty", level: "warning" });
  }
  const tabindex = Number(attr(node, "tabindex"));
  if (Number.isFinite(tabindex) && tabindex > 0) {
    issues.push({ code: "attr.positiveTabindex", level: "warning" });
  }
  const role = attr(node, "role").toLowerCase();
  if (INTERACTIVE_ROLES.has(role) && !named && !hasTextContent(doc, node)) {
    issues.push({ code: "attr.interactiveRoleNoName", level: "error" });
  }
  return issues;
}

/** Accessible-name preview for the Structure/quick-bar header (best effort). */
export function accessibleName(doc: StudioDocument, node: StudioNode): string {
  const ariaLabel = attr(node, "aria-label");
  if (ariaLabel) return ariaLabel;
  for (const key of ["text", "label", "title", "placeholder", "alt"]) {
    const v = strProp(node, key);
    if (v) return v;
  }
  const firstText = node.children.map((id) => doc.nodes[id]).find((child) => !!child && strProp(child, "text"));
  return firstText ? strProp(firstText, "text") : node.name;
}
