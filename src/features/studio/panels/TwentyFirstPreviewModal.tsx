import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Loader2,
  Lock,
  Monitor,
  Moon,
  Package,
  Plus,
  RefreshCw,
  Smartphone,
  Sun,
  Tablet,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { GlassButton } from "@/components/ui/glass-button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { ImportedComponentAsset } from "../engine/types";
import { useStudioStore } from "../state/store";
import { analyzeComponentSource, HOST_PACKAGE_VERSIONS, type ComponentAnalysis } from "../twentyfirst/analyzer";
import {
  buildAssetFromBundle,
  fetchHostDepsStatus,
  fetchTwentyFirstComponent,
  installMissingHostDeps,
  type HostDepsStatus,
  type TwentyFirstCatalogItem,
  type TwentyFirstComponentBundle,
} from "../twentyfirst/client";
import { getNativeComponentBuilt, type NativeComponentDefinition } from "../twentyfirst/nativeCatalog";
import { compileTwentyFirstSandboxHtml } from "../twentyfirst/sandboxCompiler";
import { Switch } from "@/components/ui/switch";
import { ColorInput, Row, SelectInput, TextInput } from "../ui/controls";

class ModalPreviewErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || "Preview failed to render." };
  }
  override render() {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-[var(--destructive)]/30 bg-[var(--destructive-soft)] p-6 text-center text-[12px] text-[var(--destructive)]">
          <AlertTriangle className="size-5" />
          <p className="font-semibold">Component Preview Error</p>
          <p className="max-w-md opacity-90">{this.state.message}</p>
        </div>
      );
    }
    return this.props.children;
  }
}

export interface PreviewTarget {
  nativeDef?: NativeComponentDefinition;
  catalogItem?: TwentyFirstCatalogItem;
  existingAsset?: ImportedComponentAsset;
}

export function TwentyFirstPreviewModal({
  target,
  onClose,
}: {
  target: PreviewTarget | null;
  onClose: () => void;
}) {
  const docFontFamily = useStudioStore((s) => s.doc.settings.fontFamily);
  const open = Boolean(target);
  const [tab, setTab] = React.useState<"preview" | "deps" | "source">("preview");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [bundle, setBundle] = React.useState<TwentyFirstComponentBundle | null>(null);
  const [asset, setAsset] = React.useState<ImportedComponentAsset | null>(null);
  const [analysis, setAnalysis] = React.useState<ComponentAnalysis | null>(null);
  const [hostDeps, setHostDeps] = React.useState<HostDepsStatus>({
    devInstallerAvailable: false,
    reactVersion: "18.3.1",
    dependencies: HOST_PACKAGE_VERSIONS,
  });
  const [installingDeps, setInstallingDeps] = React.useState(false);
  const [previewBp, setPreviewBp] = React.useState<"desktop" | "tablet" | "mobile">("desktop");
  const [themeMode, setThemeMode] = React.useState<"light" | "dark">("light");
  const [variantName, setVariantName] = React.useState<string>("");
  const [testProps, setTestProps] = React.useState<Record<string, unknown>>({});
  const [activeFileIdx, setActiveFileIdx] = React.useState(0);
  const [nonce, setNonce] = React.useState(0);
  const [copiedPath, setCopiedPath] = React.useState<string | null>(null);
  const [sandboxErr, setSandboxErr] = React.useState<string | null>(null);
  const frameRef = React.useRef<HTMLIFrameElement | null>(null);

  const loadTarget = React.useCallback(async (t: PreviewTarget) => {
    setLoading(true);
    setError(null);
    setSandboxErr(null);
    setTab("preview");
    setActiveFileIdx(0);
    try {
      if (t.nativeDef) {
        const built = getNativeComponentBuilt(t.nativeDef, HOST_PACKAGE_VERSIONS);
        setBundle(null);
        setAsset(built.asset);
        setAnalysis(built.analysis);
        const initial: Record<string, unknown> = {};
        for (const p of built.asset.propSchema) if (p.defaultValue !== undefined) initial[p.key] = p.defaultValue;
        setTestProps(initial);
        setVariantName(built.asset.variants?.[0] ?? "");
        return;
      }

      const depsStatus = await fetchHostDepsStatus();
      setHostDeps(depsStatus);

      if (t.existingAsset) {
        const a = t.existingAsset;
        setBundle(null);
        setAsset(a);
        setAnalysis(
          analyzeComponentSource(
            a.files,
            Object.keys(a.dependencies ?? {}),
            a.cssVars,
            depsStatus.dependencies,
          ),
        );
        const initial: Record<string, unknown> = {};
        for (const p of a.propSchema) if (p.defaultValue !== undefined) initial[p.key] = p.defaultValue;
        setTestProps(initial);
        setVariantName(a.variants?.[0] ?? "");
        return;
      }

      if (t.catalogItem) {
        const item = t.catalogItem;
        const fetched = await fetchTwentyFirstComponent(
          item.registryUrl && !/^\d+$/.test(item.id)
            ? { registryUrl: item.registryUrl, author: item.author, slug: item.slug }
            : /^\d+$/.test(item.id)
              ? { id: item.id, author: item.author, slug: item.slug }
              : item.author && item.slug
                ? { author: item.author, slug: item.slug, registryUrl: item.registryUrl }
                : { id: item.id },
        );
        setBundle(fetched);
        if (fetched.locked) {
          setAsset(null);
          setAnalysis(null);
          return;
        }
        const built = buildAssetFromBundle(fetched, item, depsStatus.dependencies);
        setAsset(built.asset);
        setAnalysis(built.analysis);
        const initial: Record<string, unknown> = {};
        for (const p of built.asset.propSchema) if (p.defaultValue !== undefined) initial[p.key] = p.defaultValue;
        setTestProps(initial);
        setVariantName(built.asset.variants?.[0] ?? "");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load component.");
      setAsset(null);
      setAnalysis(null);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (target) void loadTarget(target);
  }, [target, loadTarget]);

  const instanceId = asset ? `modal-${asset.id}` : "modal-empty";
  const srcDoc = React.useMemo(() => {
    if (!asset) return "";
    return compileTwentyFirstSandboxHtml({
      asset,
      instanceId,
      componentProps: testProps,
      variantName,
      themeMode,
      preferDemo: true,
      interactive: true,
      fontFamily: docFontFamily,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset?.id, asset?.installedAt, instanceId, nonce, docFontFamily]);

  React.useEffect(() => {
    frameRef.current?.contentWindow?.postMessage(
      {
        __hx21Update: true,
        instanceId,
        props: testProps,
        variantName,
        themeMode,
      },
      "*",
    );
  }, [instanceId, testProps, variantName, themeMode]);

  React.useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (!ev.data || ev.data.__hx21 !== true || ev.data.instanceId !== instanceId) return;
      if (ev.data.type === "error" && typeof ev.data.message === "string") {
        setSandboxErr(ev.data.message);
      } else if (ev.data.type === "ready") {
        setSandboxErr(null);
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [instanceId]);

  const missingHostPkgs = React.useMemo(
    () =>
      (analysis?.dependencyItems ?? [])
        .filter((d) => !d.installedInHost && d.sandboxSupported !== "unsupported")
        .map((d) => d.name),
    [analysis],
  );

  const handleInstallDeps = async () => {
    if (!missingHostPkgs.length) return;
    setInstallingDeps(true);
    try {
      const res = await installMissingHostDeps(missingHostPkgs);
      setHostDeps((prev) => ({
        ...prev,
        devInstallerAvailable: res.devInstallerAvailable,
        dependencies: res.dependencies,
      }));
      if (asset) {
        setAnalysis(
          analyzeComponentSource(asset.files, Object.keys(asset.dependencies ?? {}), asset.cssVars, res.dependencies),
        );
      }
      if (res.installed.length) {
        toast.success(`Installed: ${res.installed.join(", ")}`);
      } else if (res.blocked.length) {
        toast.error(res.blocked.map((b) => `${b.name}: ${b.reason}`).join(" · "));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to install dependencies.");
    } finally {
      setInstallingDeps(false);
    }
  };

  const handleAddToProject = () => {
    if (!asset) return;
    const store = useStudioStore.getState();
    const id = store.installAndInsert21stComponent(asset);
    if (id) {
      if (Object.keys(testProps).length || variantName || themeMode !== "light") {
        store.commit((d) => {
          const cur = d.nodes[id];
          if (!cur) return d;
          return {
            ...d,
            nodes: {
              ...d.nodes,
              [id]: {
                ...cur,
                props: {
                  ...cur.props,
                  componentProps: { ...testProps },
                  variantName,
                  themeMode: themeMode === "dark" ? "dark" : "auto",
                },
              },
            },
          };
        });
      }
      toast.success(`Added "${asset.name}" to your project`);
      onClose();
    }
  };

  const title = asset?.name || target?.nativeDef?.name || target?.catalogItem?.name || "Component";
  const author = asset?.author || (target?.nativeDef ? "Harnex Studio" : target?.catalogItem?.author);
  const description = asset?.description || target?.nativeDef?.description || target?.catalogItem?.description;
  const url = asset?.url || target?.catalogItem?.url;
  const sourceBadge =
    asset?.source === "harnex-native" || target?.nativeDef
      ? "Harnex Native"
      : asset?.source === "shadcn-url" || target?.catalogItem?.sourceLabel === "Open Source"
        ? "Open Source"
        : asset?.source === "manual"
          ? "Manual TSX"
          : "21st.dev";
  const frameWidth = previewBp === "mobile" ? "390px" : previewBp === "tablet" ? "768px" : "100%";

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="hx-theme flex h-[88dvh] w-[min(1180px,calc(100vw-2rem))] max-w-none flex-col gap-3 p-4 sm:w-[min(1180px,calc(100vw-2rem))] sm:p-5"
        aria-describedby={undefined}
      >
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3 pe-8">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle className="text-[16px] font-semibold tracking-tight">{title}</DialogTitle>
              <span className="rounded-full border border-[var(--primary)]/35 bg-[var(--primary-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--primary)]">
                {sourceBadge}
              </span>
              {author ? (
                <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-[11px] font-medium text-[var(--muted-foreground)]">
                  @{author}
                </span>
              ) : null}
              {asset?.license ? (
                <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[10.5px] text-[var(--muted-foreground)]">
                  {asset.license}
                </span>
              ) : null}
            </div>
            {description ? (
              <p className="line-clamp-2 text-[12px] text-[var(--muted-foreground)]">{description}</p>
            ) : null}
          </div>
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-2.5 py-1 text-[11.5px] text-[var(--muted-foreground)] transition-colors hover:border-[var(--primary)] hover:text-foreground"
            >
              <span>{sourceBadge === "Open Source" ? "Source Docs" : "21st.dev"}</span>
              <ExternalLink className="size-3" />
            </a>
          ) : null}
        </div>

        {/* Navigation tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2.5">
          <Tabs value={tab} onValueChange={(v) => setTab(v as "preview" | "deps" | "source")}>
            <TabsList aria-label="Component details" className="[&_[role=tab]]:min-h-7 [&_[role=tab]]:px-3 [&_[role=tab]]:py-1 [&_[role=tab]]:text-[12px]">
              <TabsTrigger value="preview">
                <Eye className="size-3.5" />
                <span>Live Preview</span>
              </TabsTrigger>
              <TabsTrigger value="deps">
                <Package className="size-3.5" />
                <span>Dependencies ({analysis?.npmPackages.length ?? 0})</span>
              </TabsTrigger>
              <TabsTrigger value="source">
                <Code2 className="size-3.5" />
                <span>Source ({asset?.files.length ?? 0})</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {tab === "preview" && asset ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex items-center rounded-full border border-[var(--border)] bg-[var(--surface-2)] p-0.5">
                {(
                  [
                    ["desktop", Monitor],
                    ["tablet", Tablet],
                    ["mobile", Smartphone],
                  ] as const
                ).map(([bpKey, Icon]) => (
                  <button
                    key={bpKey}
                    type="button"
                    onClick={() => setPreviewBp(bpKey)}
                    aria-label={bpKey}
                    className={cn(
                      "grid size-6 place-items-center rounded-full transition-colors",
                      previewBp === bpKey ? "bg-[var(--surface-1)] text-[var(--primary)] shadow-xs" : "text-[var(--muted-foreground)] hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3.5" />
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setThemeMode((m) => (m === "dark" ? "light" : "dark"))}
                aria-label="Toggle dark preview"
                title="Toggle Light / Dark"
                className="grid size-7 place-items-center rounded-full border border-[var(--border)] bg-[var(--surface-1)] text-[var(--muted-foreground)] hover:text-foreground"
              >
                {themeMode === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSandboxErr(null);
                  setNonce((n) => n + 1);
                }}
                aria-label="Reload preview"
                title="Reload preview"
                className="grid size-7 place-items-center rounded-full border border-[var(--border)] bg-[var(--surface-1)] text-[var(--muted-foreground)] hover:text-foreground"
              >
                <RefreshCw className="size-3.5" />
              </button>
            </div>
          ) : null}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-hidden">
          {loading ? (
            <div className="grid h-full place-items-center">
              <div className="flex items-center gap-2 text-[13px] text-[var(--muted-foreground)]">
                <Loader2 className="size-4 animate-spin text-[var(--primary)]" />
                <span>Retrieving component source & resolving dependencies…</span>
              </div>
            </div>
          ) : error ? (
            <div className="grid h-full place-items-center p-6">
              <div className="max-w-md space-y-3 rounded-2xl border border-[var(--destructive)]/30 bg-[var(--destructive-soft)] p-5 text-center">
                <AlertTriangle className="mx-auto size-6 text-[var(--destructive)]" />
                <p className="text-[13px] font-semibold text-[var(--destructive)]">Could not load component</p>
                <p className="text-[12px] text-[var(--muted-foreground)]">{error}</p>
                <button
                  type="button"
                  onClick={() => target && void loadTarget(target)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-1)] px-3.5 py-1.5 text-[12px] font-medium text-foreground shadow-xs hover:bg-[var(--hx-hover)]"
                >
                  <RefreshCw className="size-3.5" /> Retry
                </button>
              </div>
            </div>
          ) : bundle?.locked ? (
            <div className="grid h-full place-items-center p-6">
              <div className="max-w-md space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] p-6 text-center">
                <Lock className="mx-auto size-7 text-[var(--warning)]" />
                <p className="text-[14px] font-semibold text-foreground">21st.dev Retrieval Limit / Paid Component</p>
                <p className="text-[12px] leading-relaxed text-[var(--muted-foreground)]">
                  {bundle.message || "This component requires a 21st.dev paid plan or your daily free quota has been reached."}
                </p>
                {bundle.upgradeUrl ? (
                  <a
                    href={bundle.upgradeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-2 text-[12.5px] font-medium text-white"
                  >
                    <span>View Plans on 21st.dev</span>
                    <ExternalLink className="size-3.5" />
                  </a>
                ) : null}
              </div>
            </div>
          ) : tab === "preview" && asset ? (
            <div className="grid h-full min-h-0 gap-3 lg:grid-cols-[minmax(0,1fr)_270px]">
              <ModalPreviewErrorBoundary>
                <div
                  className={cn(
                    "relative flex h-full min-h-[280px] flex-col items-center justify-center overflow-auto rounded-2xl border border-[var(--border)] p-4",
                    themeMode === "dark" ? "bg-[#0b0d14]" : "studio-canvas-bg",
                  )}
                >
                  {sandboxErr ? (
                    <div className="mb-2 w-full rounded-xl border border-[var(--destructive)]/30 bg-[var(--destructive-soft)] px-3 py-2 text-[11.5px] text-[var(--destructive)]">
                      {sandboxErr}
                    </div>
                  ) : null}
                  <iframe
                    ref={frameRef}
                    key={`${asset.id}-${nonce}`}
                    title={asset.name}
                    sandbox="allow-scripts"
                    srcDoc={srcDoc}
                    className="h-full min-h-[300px] rounded-xl bg-transparent transition-[width] duration-200"
                    style={{ width: frameWidth, maxWidth: "100%", border: 0 }}
                  />
                </div>
              </ModalPreviewErrorBoundary>

              {/* Variant & Prop Tester */}
              <div className="hx-scroll flex min-h-0 flex-col gap-3 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-2)]/50 p-3">
                <div className="text-[11.5px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                  Variants &amp; Props
                </div>
                {asset.variants && asset.variants.length > 0 ? (
                  <Row label="Variant">
                    <SelectInput
                      value={variantName || asset.variants[0]!}
                      ariaLabel="Variant"
                      onChange={setVariantName}
                      options={asset.variants.map((v) => ({ value: v, label: v }))}
                    />
                  </Row>
                ) : null}
                {asset.propSchema.length === 0 ? (
                  <p className="text-[11.5px] leading-relaxed text-[var(--muted-foreground)]">
                    No configurable TypeScript props were declared in this component&apos;s interface. You can still customize wrapper spacing, backgrounds, borders, and responsive layout after adding it to the canvas.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {asset.propSchema.map((prop) => {
                      const val = testProps[prop.key] ?? prop.defaultValue ?? "";
                      if (prop.type === "boolean") {
                        return (
                          <Row key={prop.key} label={prop.label}>
                            <div className="flex justify-end">
                              <Switch
                                checked={Boolean(val)}
                                onCheckedChange={(v: boolean) => setTestProps((prev) => ({ ...prev, [prop.key]: v }))}
                              />
                            </div>
                          </Row>
                        );
                      }
                      if (prop.type === "select" && prop.options?.length) {
                        return (
                          <Row key={prop.key} label={prop.label}>
                            <SelectInput
                              value={String(val || prop.options[0]!)}
                              ariaLabel={prop.label}
                              onChange={(v) => setTestProps((prev) => ({ ...prev, [prop.key]: v }))}
                              options={prop.options.map((o) => ({ value: o, label: o }))}
                            />
                          </Row>
                        );
                      }
                      if (prop.type === "color") {
                        return (
                          <Row key={prop.key} label={prop.label}>
                            <ColorInput
                              value={String(val || "#5a45f2")}
                              ariaLabel={prop.label}
                              onCommit={(v) => setTestProps((prev) => ({ ...prev, [prop.key]: v }))}
                            />
                          </Row>
                        );
                      }
                      return (
                        <Row key={prop.key} label={prop.label}>
                          <TextInput
                            value={String(val)}
                            numeric={prop.type === "number"}
                            ariaLabel={prop.label}
                            onCommit={(v) =>
                              setTestProps((prev) => ({
                                ...prev,
                                [prop.key]: prop.type === "number" ? Number(v) || 0 : v,
                              }))
                            }
                          />
                        </Row>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : tab === "deps" && analysis ? (
            <div className="hx-scroll h-full space-y-4 overflow-y-auto pe-1">
              {analysis.compatibilityWarnings.length > 0 ? (
                <div className="space-y-1 rounded-xl border border-[var(--warning)]/35 bg-[var(--warning)]/10 p-3 text-[12px]">
                  <div className="font-semibold text-foreground">Compatibility Notes</div>
                  {analysis.compatibilityWarnings.map((w) => (
                    <p key={w} className="text-[var(--muted-foreground)]">• {w}</p>
                  ))}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-[13px] font-semibold">Detected NPM Packages</h4>
                  <p className="text-[11.5px] text-[var(--muted-foreground)]">
                    Checked against host project (React {hostDeps.reactVersion}) and Studio sandbox runtime.
                  </p>
                </div>
                {missingHostPkgs.length > 0 && hostDeps.devInstallerAvailable ? (
                  <GlassButton variant="pill" size="xs" active disabled={installingDeps} onClick={() => void handleInstallDeps()}>
                    {installingDeps ? <Loader2 className="size-3 animate-spin" /> : <Download className="size-3" />}
                    <span>Install {missingHostPkgs.length} Missing in Dev</span>
                  </GlassButton>
                ) : null}
              </div>

              {analysis.dependencyItems.length === 0 ? (
                <p className="rounded-xl bg-[var(--surface-2)] p-3 text-[12px] text-[var(--muted-foreground)]">
                  Zero external npm packages required — uses React &amp; Tailwind CSS only.
                </p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {analysis.dependencyItems.map((dep) => (
                    <div key={dep.name} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-2.5 text-[12px]">
                      <div className="min-w-0">
                        <div className="truncate font-mono font-semibold text-foreground">{dep.name}</div>
                        <div className="text-[10.5px] text-[var(--muted-foreground)]">
                          {dep.kind} · {dep.note}
                        </div>
                      </div>
                      {dep.installedInHost ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--success)]/15 px-2 py-0.5 text-[10.5px] font-medium text-[var(--success)]">
                          <CheckCircle2 className="size-3" /> {dep.hostVersion ?? "installed"}
                        </span>
                      ) : dep.sandboxSupported === "unsupported" ? (
                        <span className="shrink-0 rounded-full bg-[var(--destructive-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--destructive)]">
                          Unsupported
                        </span>
                      ) : (
                        <span className="shrink-0 rounded-full bg-[var(--primary-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--primary)]">
                          ESM Sandbox
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-[var(--border)] p-3 text-[12px]">
                  <div className="mb-1.5 font-semibold">Icon Dependencies ({analysis.iconNames.length})</div>
                  {analysis.iconNames.length ? (
                    <div className="flex flex-wrap gap-1">
                      {analysis.iconNames.map((ic) => (
                        <span key={ic} className="rounded-md bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10.5px]">
                          {ic}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11.5px] text-[var(--muted-foreground)]">None</p>
                  )}
                </div>
                <div className="rounded-xl border border-[var(--border)] p-3 text-[12px]">
                  <div className="mb-1.5 font-semibold">Animations &amp; Styles</div>
                  <div className="flex flex-wrap gap-1">
                    {[...analysis.animationLibraries, ...analysis.styleRequirements].map((s) => (
                      <span key={s} className="rounded-md bg-[var(--surface-2)] px-1.5 py-0.5 text-[10.5px]">
                        {s}
                      </span>
                    ))}
                    {analysis.animationLibraries.length === 0 && analysis.styleRequirements.length === 0 ? (
                      <span className="text-[11.5px] text-[var(--muted-foreground)]">Standard Tailwind CSS</span>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          ) : tab === "source" && asset ? (
            <div className="flex h-full min-h-0 flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1">
                  {asset.files.map((f, idx) => (
                    <button
                      key={f.path}
                      type="button"
                      onClick={() => setActiveFileIdx(idx)}
                      className={cn(
                        "rounded-full px-2.5 py-1 font-mono text-[11px] transition-colors",
                        activeFileIdx === idx
                          ? "bg-[var(--primary)] text-white"
                          : "bg-[var(--surface-2)] text-[var(--muted-foreground)] hover:text-foreground",
                      )}
                    >
                      {f.path}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const current = asset.files[activeFileIdx];
                    if (!current) return;
                    await navigator.clipboard.writeText(current.content).catch(() => undefined);
                    setCopiedPath(current.path);
                    setTimeout(() => setCopiedPath(null), 1500);
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--muted-foreground)] hover:text-foreground"
                >
                  {copiedPath === asset.files[activeFileIdx]?.path ? <Check className="size-3 text-[var(--success)]" /> : <Copy className="size-3" />}
                  <span>Copy</span>
                </button>
              </div>
              <pre className="hx-scroll min-h-0 flex-1 overflow-auto rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3 font-mono text-[11.5px] leading-relaxed text-foreground">
                <code>{asset.files[activeFileIdx]?.content ?? ""}</code>
              </pre>
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
          <div className="text-[11.5px] text-[var(--muted-foreground)]">
            {asset
              ? missingHostPkgs.length > 0
                ? `${Object.keys(asset.dependencies).length} deps · Missing in host: ${missingHostPkgs.join(", ")} (runs via isolated ESM sandbox)`
                : `Token-synced · Isolated sandbox · ${Object.keys(asset.dependencies).length} dependencies resolved`
              : "Powered by Harnex Native, open-source registries & 21st.dev MCP"}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full px-3.5 py-1.5 text-[12px] font-medium text-[var(--muted-foreground)] hover:bg-[var(--hx-hover)] hover:text-foreground"
            >
              Close
            </button>
            <GlassButton
              variant="pill"
              size="sm"
              active
              disabled={!asset || loading || !!bundle?.locked}
              onClick={handleAddToProject}
            >
              <Plus className="size-3.5" />
              <span>Insert Component</span>
            </GlassButton>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
