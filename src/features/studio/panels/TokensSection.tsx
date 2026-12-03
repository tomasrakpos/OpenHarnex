// Design tokens panel: create/rename/edit/delete tokens exposed project-wide
// as engine-reserved --hs-tok-* CSS variables. Renaming rewrites references;
// deleting inlines the raw value; every row shows live usage counts.

import * as React from "react";
import { Check, Copy, Pencil, Plus } from "lucide-react";
import { addToken, listTokens, removeToken, tokenUsages, updateToken } from "../engine/tokens";
import { TOKEN_KINDS, type TokenKind } from "../engine/types";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { inputCls, SelectInput, SmallButton, TextInput } from "../ui/controls";
import { cn } from "@/lib/utils";

function KindSwatch({ kind, value }: { kind: TokenKind; value: string }) {
  if (kind === "color") {
    return (
      <span
        aria-hidden
        className="size-4 shrink-0 rounded-full border border-[var(--border-strong)]"
        style={{ background: value }}
        title={value}
      />
    );
  }
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[7.5px] font-bold uppercase text-[var(--muted-foreground)]"
      title={kind}
    >
      {kind === "fontFamily" ? "A" : kind === "fontSize" ? "T" : kind === "spacing" ? "↔" : kind === "radius" ? "⌒" : kind === "shadow" ? "▨" : "▭"}
    </span>
  );
}

export function TokensSection() {
  const t = useStudioT();
  const doc = useStudioStore((s) => s.doc);
  const tokens = listTokens(doc);
  const [name, setName] = React.useState("");
  const [kind, setKind] = React.useState<TokenKind>("color");
  const [value, setValue] = React.useState("");
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editName, setEditName] = React.useState("");
  const [editValue, setEditValue] = React.useState("");
  const [copiedId, setCopiedId] = React.useState<string | null>(null);

  const usageCounts = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const token of tokens) map.set(token.id, tokenUsages(doc, token).length);
    return map;
  }, [doc, tokens]);

  const commit = useStudioStore((s) => s.commit);

  const handleAdd = () => {
    const result = commit((d) => addToken(d, { name, kind, value })?.doc ?? d);
    if (result) {
      setName("");
      setValue("");
    }
  };

  const handleCopy = (varName: string, id: string) => {
    navigator.clipboard?.writeText(`var(${varName})`).catch(() => undefined);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1200);
  };

  const kindOptions = TOKEN_KINDS.map((k) => ({ value: k, label: t(`studio.tokens.kind.${k}`) }));

  return (
    <div className="space-y-2">
      {tokens.length === 0 ? (
        <p className="text-[11.5px] leading-relaxed text-[var(--muted-foreground)]">{t("studio.tokens.empty")}</p>
      ) : null}

      {tokens.map((token) => {
        const usage = usageCounts.get(token.id) ?? 0;
        const isEditing = editingId === token.id;
        return (
          <div key={token.id} className="rounded-[10px] border border-[var(--border)] bg-[var(--surface-1)] p-1.5">
            <div className="flex items-center gap-1.5">
              <KindSwatch kind={token.kind} value={token.value} />
              {isEditing ? (
                <>
                  <TextInput
                    value={editName}
                    onCommit={(v) => setEditName(v)}
                    ariaLabel={t("studio.tokens.name")}
                    className="h-6 min-w-0 flex-1 text-[11.5px]"
                  />
                  <TextInput
                    value={editValue}
                    onCommit={(v) => setEditValue(v)}
                    ariaLabel={t("studio.tokens.value")}
                    className="h-6 min-w-0 flex-1 text-[11.5px]"
                  />
                  <SmallButton
                    title={t("studio.tokens.done")}
                    tone="primary"
                    onClick={() => {
                      commit((d) => updateToken(d, token.id, { name: editName, value: editValue }), { coalesce: `token-${token.id}` });
                      setEditingId(null);
                    }}
                  >
                    <Check className="size-3.5" />
                  </SmallButton>
                  <SmallButton title={t("studio.tokens.cancel")} onClick={() => setEditingId(null)}>
                    ✕
                  </SmallButton>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-foreground" title={`${token.name} → ${token.varName}`}>
                    {token.name}
                  </span>
                  <span className="shrink-0 truncate font-mono text-[10px] text-[var(--muted-foreground)]" title={token.value}>
                    {token.value}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-1.5 text-[9.5px] font-medium",
                      usage ? "bg-[var(--primary-soft)] text-[var(--primary)]" : "bg-[var(--surface-3)] text-[var(--muted-foreground)]",
                    )}
                    title={usage ? t("studio.tokens.usageCount", { count: String(usage) }) : t("studio.tokens.noUsage")}
                  >
                    {usage}
                  </span>
                  <SmallButton title={t("studio.tokens.copyVar")} onClick={() => handleCopy(token.varName, token.id)}>
                    {copiedId === token.id ? <Check className="size-3.5 text-[var(--primary)]" /> : <Copy className="size-3.5" />}
                  </SmallButton>
                  <SmallButton
                    title={t("studio.tokens.rename")}
                    onClick={() => {
                      setEditingId(token.id);
                      setEditName(token.name);
                      setEditValue(token.value);
                    }}
                  >
                    <Pencil className="size-3.5" />
                  </SmallButton>
                  <SmallButton
                    title={t("studio.tokens.delete")}
                    tone="danger"
                    onClick={() => commit((d) => removeToken(d, token.id))}
                  >
                    ✕
                  </SmallButton>
                </>
              )}
            </div>
          </div>
        );
      })}

      <div className="flex items-center gap-1.5 rounded-[10px] border border-dashed border-[var(--border)] p-1.5">
        <TextInput
          value={name}
          onCommit={setName}
          placeholder={t("studio.tokens.namePlaceholder")}
          ariaLabel={t("studio.tokens.name")}
          className="h-7 min-w-0 flex-1 text-[11.5px]"
        />
        <SelectInput
          value={kind}
          onChange={(v) => setKind(v as TokenKind)}
          options={kindOptions}
          ariaLabel={t("studio.tokens.kind")}
          className="h-7 w-[86px] shrink-0 text-[11.5px]"
        />
        <TextInput
          value={value}
          onCommit={setValue}
          placeholder={t("studio.tokens.valuePlaceholder")}
          ariaLabel={t("studio.tokens.value")}
          className={cn(inputCls, "h-7 min-w-0 flex-1 text-[11.5px]")}
        />
        <SmallButton title={t("studio.tokens.add")} tone="primary" onClick={handleAdd} disabled={!name.trim() || !value.trim()}>
          <Plus className="size-3.5" />
        </SmallButton>
      </div>
      <p className="text-[10.5px] leading-relaxed text-[var(--muted-foreground)]">{t("studio.tokens.hint")}</p>
    </div>
  );
}
