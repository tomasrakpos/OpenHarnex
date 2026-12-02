import { ShieldCheck } from "lucide-react";
import * as React from "react";
import { setProps, setStyles, updateSettings } from "../engine/document";
import { exportSite } from "../engine/render";
import { parseDeclarations } from "../engine/sanitize";
import { sanitizeCustomHtml } from "../canvas/Canvas";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { SmallButton } from "../ui/controls";
import { CodeEditor } from "./CodeEditor";
import { Segmented } from "@/components/ui/segmented";

type Tab = "element" | "html" | "pageCss" | "pageJs" | "generated";

export function CodePanel() {
  const t = useStudioT();
  const selection = useStudioStore((s) => s.selection);
  const doc = useStudioStore((s) => s.doc);
  const node = selection.length === 1 ? doc.nodes[selection[0]!] : undefined;
  const [tab, setTab] = React.useState<Tab>(node ? "element" : "pageCss");
  const effective: Tab = (tab === "element" && !node) || (tab === "html" && node?.type !== "html") ? "pageCss" : tab;

  const tabs: { value: Tab; label: string }[] = [
    ...(node ? [{ value: "element" as const, label: t("studio.code.element") }] : []),
    ...(node?.type === "html" ? [{ value: "html" as const, label: "HTML" }] : []),
    { value: "pageCss", label: t("studio.code.pageCss") },
    { value: "pageJs", label: t("studio.code.pageJs") },
    { value: "generated", label: t("studio.code.generated") },
  ];

  return (
    <div className="space-y-3 p-3">
      <div className="overflow-x-auto">
        <Segmented size="sm" value={effective} onChange={setTab} options={tabs} aria-label="Code" />
      </div>
      {effective === "element" && node ? <ElementCss key={`${node.id}`} nodeId={node.id} /> : null}
      {effective === "html" && node ? <HtmlEditor key={node.id} nodeId={node.id} /> : null}
      {effective === "pageCss" ? <PageCode kind="css" /> : null}
      {effective === "pageJs" ? <PageCode kind="js" /> : null}
      {effective === "generated" ? <Generated /> : null}
    </div>
  );
}

function ElementCss({ nodeId }: { nodeId: string }) {
  const t = useStudioT();
  const bp = useStudioStore((s) => s.breakpoint);
  const state = useStudioStore((s) => s.editState);
  const decl = useStudioStore((s) => s.doc.nodes[nodeId]?.styles[bp]?.[state]);
  const source = React.useMemo(
    () => Object.entries(decl ?? {}).map(([k, v]) => `${k}: ${v};`).join("\n"),
    [decl],
  );
  const [draft, setDraft] = React.useState(source);
  const [rejected, setRejected] = React.useState<string[]>([]);
  React.useEffect(() => setDraft(source), [source]);
  const apply = () => {
    const parsed = parseDeclarations(draft);
    setRejected(parsed.rejected);
    const clear = Object.fromEntries(Object.keys(decl ?? {}).map((k) => [k, null]));
    useStudioStore.getState().commit((d) => setStyles(d, [nodeId], bp, state, { ...clear, ...parsed.styles }));
  };
  return (
    <div className="space-y-2">
      <p className="text-[11.5px] text-[var(--muted-foreground)]">
        {t("studio.code.elementHint", { bp: t(`studio.bp.${bp}`), state: t(`studio.state.${state}`) })}
      </p>
      <CodeEditor value={draft} onChange={setDraft} language="css" ariaLabel={t("studio.code.element")} height={240} />
      {rejected.length ? (
        <p className="text-[11px] text-[var(--warning)]">{t("studio.code.rejected", { list: rejected.slice(0, 6).join(" · ") })}</p>
      ) : null}
      <SmallButton tone="primary" onClick={apply} disabled={draft === source}>
        {t("studio.code.apply")}
      </SmallButton>
    </div>
  );
}

function HtmlEditor({ nodeId }: { nodeId: string }) {
  const t = useStudioT();
  const html = useStudioStore((s) => String(s.doc.nodes[nodeId]?.props.html ?? ""));
  const [draft, setDraft] = React.useState(html);
  React.useEffect(() => setDraft(html), [html]);
  return (
    <div className="space-y-2">
      <p className="flex items-start gap-1.5 text-[11.5px] text-[var(--muted-foreground)]">
        <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-[var(--success)]" />
        Sanitized with DOMPurify — scripts, iframes, forms and event handlers are removed.
      </p>
      <CodeEditor value={draft} onChange={setDraft} language="html" ariaLabel={t("studio.code.html")} height={260} />
      <SmallButton
        tone="primary"
        disabled={draft === html}
        onClick={() => useStudioStore.getState().commit((d) => setProps(d, nodeId, { html: draft }))}
      >
        {t("studio.code.apply")}
      </SmallButton>
    </div>
  );
}

function PageCode({ kind }: { kind: "css" | "js" }) {
  const t = useStudioT();
  const value = useStudioStore((s) => (kind === "css" ? s.doc.settings.customCss : s.doc.settings.customJs));
  const [draft, setDraft] = React.useState(value);
  React.useEffect(() => setDraft(value), [value]);
  return (
    <div className="space-y-2">
      {kind === "js" ? (
        <p className="flex items-start gap-1.5 rounded-[9px] bg-[var(--surface-2)] p-2 text-[11.5px] leading-snug text-[var(--muted-foreground)]">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-[var(--success)]" />
          {t("studio.code.jsNote")}
        </p>
      ) : null}
      <CodeEditor
        value={draft}
        onChange={setDraft}
        language={kind === "css" ? "css" : "javascript"}
        ariaLabel={kind === "css" ? t("studio.code.pageCss") : t("studio.code.pageJs")}
        height={320}
      />
      <SmallButton
        tone="primary"
        disabled={draft === value}
        onClick={() =>
          useStudioStore.getState().commit((d) => updateSettings(d, kind === "css" ? { customCss: draft } : { customJs: draft }))
        }
      >
        {t("studio.code.apply")}
      </SmallButton>
    </div>
  );
}

function Generated() {
  const t = useStudioT();
  const doc = useStudioStore((s) => s.doc);
  const [which, setWhich] = React.useState<"html" | "css" | "js">("html");
  const bundle = React.useMemo(() => exportSite(doc, sanitizeCustomHtml), [doc]);
  return (
    <div className="space-y-2">
      <Segmented
        size="sm"
        value={which}
        onChange={setWhich}
        options={[
          { value: "html", label: "HTML" },
          { value: "css", label: "CSS" },
          { value: "js", label: "JS" },
        ]}
        aria-label={t("studio.code.generated")}
      />
      <p className="text-[11px] text-[var(--muted-foreground)]">{t("studio.code.readonly")}</p>
      <CodeEditor
        value={which === "html" ? bundle.html : which === "css" ? bundle.css : bundle.js}
        language={which === "html" ? "html" : which === "css" ? "css" : "javascript"}
        readOnly
        ariaLabel={t("studio.code.generated")}
        height={420}
      />
    </div>
  );
}
