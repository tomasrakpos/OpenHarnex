// Accessibility inspector section — friendly controls for the safe attribute
// subset (aria-label, role, title, tabindex) plus a static audit of common
// violations for the selected node.

import { AlertTriangle, ShieldCheck } from "lucide-react";
import * as React from "react";
import { updateNode } from "../engine/document";
import { sanitizeAttributes } from "../engine/sanitize";
import type { StudioNode } from "../engine/types";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { Row, Section, SelectInput, TextInput } from "../ui/controls";
import { a11yIssues, type A11yCode } from "./inspectorHelpers";

const ROLE_OPTIONS = [
  "",
  "button",
  "link",
  "navigation",
  "main",
  "banner",
  "complementary",
  "contentinfo",
  "region",
  "search",
  "form",
  "toolbar",
  "tab",
  "tablist",
  "menu",
  "menubar",
  "dialog",
  "alert",
  "status",
  "list",
  "listitem",
  "img",
  "presentation",
  "none",
] as const;

export function AccessibilitySection({ node }: { node: StudioNode }) {
  const t = useStudioT();
  const doc = useStudioStore((s) => s.doc);
  const commit = useStudioStore((s) => s.commit);

  const attributes = node.attributes ?? {};
  const setAttr = (name: string, value: string) => {
    const next = { ...attributes };
    if (value.trim()) next[name] = value.trim();
    else delete next[name];
    commit((d) => updateNode(d, node.id, { attributes: sanitizeAttributes(next) }));
  };

  const issues = React.useMemo(() => a11yIssues(doc, node), [doc, node]);
  const messageFor = (code: A11yCode): string => t(`studio.a11y.${code}`);

  return (
    <Section title={t("studio.sec.accessibility")} keywords={["accessibility", "a11y", "aria", "screen reader", "keyboard", "alt", "role", "label"]} defaultOpen={false}>
      <Row label={t("studio.a11y.ariaLabel")} keywords={["aria label", "accessible name", "screen reader"]}>
        <TextInput value={attributes["aria-label"] ?? ""} placeholder="e.g. Close menu" onCommit={(v) => setAttr("aria-label", v)} ariaLabel={t("studio.a11y.ariaLabel")} />
      </Row>
      <Row label={t("studio.a11y.role")} keywords={["aria role", "semantic role"]}>
        <SelectInput value={attributes["role"] ?? ""} onChange={(v) => setAttr("role", v)} options={ROLE_OPTIONS.map((r) => ({ value: r, label: r || "—" }))} ariaLabel={t("studio.a11y.role")} />
      </Row>
      <Row label={t("studio.a11y.title")} keywords={["tooltip", "title attribute"]}>
        <TextInput value={attributes["title"] ?? ""} placeholder="Hover text" onCommit={(v) => setAttr("title", v)} ariaLabel={t("studio.a11y.title")} />
      </Row>
      <Row label={t("studio.a11y.tabindex")} keywords={["tab index", "keyboard focus", "focus order"]}>
        <TextInput
          value={attributes["tabindex"] ?? ""}
          numeric
          placeholder="0 / -1"
          onCommit={(v) => {
            const n = Number(v);
            if (v === "") setAttr("tabindex", "");
            else if (Number.isFinite(n) && n >= -1 && n <= 100) setAttr("tabindex", String(Math.round(n)));
          }}
          ariaLabel={t("studio.a11y.tabindex")}
        />
      </Row>
      <Row label={t("studio.a11y.lang")} keywords={["language", "dir", "direction"]}>
        <TextInput value={attributes["lang"] ?? ""} placeholder="en" onCommit={(v) => setAttr("lang", v)} ariaLabel={t("studio.a11y.lang")} />
      </Row>

      <div className="rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)]/40 p-2">
        {issues.length === 0 ? (
          <p className="flex items-center gap-1.5 text-[11.5px] text-[var(--success)]">
            <ShieldCheck className="size-3.5 shrink-0" />
            {t("studio.a11y.ok")}
          </p>
        ) : (
          <ul className="space-y-1">
            {issues.map((issue) => (
              <li key={issue.code} className={cnRow(issue.level)}>
                <AlertTriangle className={cnIcon(issue.level)} />
                <span>{messageFor(issue.code)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="text-[10.5px] leading-snug text-[var(--faint)]">{t("studio.a11y.hint")}</p>
    </Section>
  );
}

function cnRow(level: "error" | "warning"): string {
  return `flex items-start gap-1.5 text-[11.5px] leading-snug ${level === "error" ? "text-[var(--destructive)]" : "text-[var(--warning)]"}`;
}

function cnIcon(level: "error" | "warning"): string {
  return `mt-0.5 size-3.5 shrink-0 ${level === "error" ? "text-[var(--destructive)]" : "text-[var(--warning)]"}`;
}
