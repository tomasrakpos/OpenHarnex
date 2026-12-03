import * as React from "react";
import { setProps } from "../engine/document";
import type { ImportedComponentAsset, StudioDocument, StudioNode } from "../engine/types";
import { useStudioStore } from "../state/store";
import { compileTwentyFirstSandboxHtml } from "../twentyfirst/sandboxCompiler";
import { elementFor, rectOf } from "./dnd";

interface IslandEntry {
  node: StudioNode;
  asset: ImportedComponentAsset;
}

function collectVisible21stNodes(doc: StudioDocument): IslandEntry[] {
  const out: IslandEntry[] = [];
  const walk = (id: string) => {
    const node = doc.nodes[id];
    if (!node || node.hidden) return;
    if (node.type === "component-21st") {
      const assetId = typeof node.props.assetId === "string" ? node.props.assetId : "";
      const asset = assetId ? doc.externalComponents?.[assetId] : undefined;
      if (asset) out.push({ node, asset });
    }
    for (const childId of node.children) walk(childId);
  };
  walk(doc.rootId);
  return out;
}

function TwentyFirstIslandFrame({
  node,
  asset,
  rect,
  interactive,
  fontFamily,
  onMeasuredHeight,
}: {
  node: StudioNode;
  asset: ImportedComponentAsset;
  rect: { x: number; y: number; w: number; h: number };
  interactive: boolean;
  fontFamily?: string;
  onMeasuredHeight: (nodeId: string, height: number) => void;
}) {
  const frameRef = React.useRef<HTMLIFrameElement | null>(null);
  const componentProps = (node.props.componentProps as Record<string, unknown> | undefined) ?? {};
  const variantName = typeof node.props.variantName === "string" ? node.props.variantName : "";
  const themeMode =
    node.props.themeMode === "dark" || node.props.themeMode === "light" ? node.props.themeMode : "auto";

  const srcDoc = React.useMemo(
    () =>
      compileTwentyFirstSandboxHtml({
        asset,
        instanceId: node.id,
        componentProps,
        variantName,
        themeMode,
        preferDemo: true,
        interactive,
        fontFamily,
      }),
    // Only recompile full HTML when asset, node id, interactivity, or document font changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [asset.id, asset.installedAt, node.id, interactive, fontFamily],
  );

  // Push live prop / variant / theme updates to the running sandbox iframe without reloading.
  React.useEffect(() => {
    frameRef.current?.contentWindow?.postMessage(
      {
        __hx21Update: true,
        instanceId: node.id,
        props: componentProps,
        variantName,
        themeMode,
      },
      "*",
    );
  }, [node.id, componentProps, variantName, themeMode]);

  React.useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (!ev.data || ev.data.__hx21 !== true || ev.data.instanceId !== node.id) return;
      if (ev.data.type === "height" && typeof ev.data.height === "number" && ev.data.height >= 40) {
        onMeasuredHeight(node.id, Math.round(ev.data.height));
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [node.id, onMeasuredHeight]);

  return (
    <iframe
      ref={frameRef}
      title={asset.name}
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      style={{
        position: "absolute",
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        border: 0,
        background: "transparent",
        pointerEvents: interactive ? "auto" : "none",
        borderRadius: "inherit",
        zIndex: interactive ? 4 : 1,
      }}
    />
  );
}

export function TwentyFirstCanvasIslands({
  idoc,
  doc,
  tick,
}: {
  idoc: Document | null;
  doc: StudioDocument;
  tick: number;
}) {
  const interactive = useStudioStore((s) => s.interactiveCanvas);
  const entries = React.useMemo(() => collectVisible21stNodes(doc), [doc]);
  const heightsRef = React.useRef<Record<string, number>>({});

  const onMeasuredHeight = React.useCallback(
    (nodeId: string, height: number) => {
      if (!idoc) return;
      const el = elementFor(idoc, nodeId);
      if (el) {
        const clamped = Math.max(48, Math.min(2400, height));
        if (Math.abs((heightsRef.current[nodeId] ?? 0) - clamped) >= 4) {
          heightsRef.current[nodeId] = clamped;
          el.style.minHeight = `${clamped}px`;
          const fb = el.querySelector<HTMLElement>("[data-hs-21st-fallback]");
          if (fb) fb.style.opacity = "0";
          const currentMin = Number(useStudioStore.getState().doc.nodes[nodeId]?.props.minHeight ?? 0);
          if (Math.abs(currentMin - clamped) >= 12) {
            // Update quietly only if significantly different and no AI draft is active.
            const s = useStudioStore.getState();
            if (!s.aiDraft && s.doc.nodes[nodeId]) {
              s.commit((d) => setProps(d, nodeId, { minHeight: clamped }), { coalesce: `21st-h-${nodeId}` });
            }
          }
        }
      }
    },
    [idoc],
  );

  void tick;
  if (!idoc || entries.length === 0) return null;

  return (
    <div className="pointer-events-none absolute inset-0" style={{ zIndex: interactive ? 4 : 1 }}>
      {entries.map(({ node, asset }) => {
        const el = elementFor(idoc, node.id);
        if (!el) return null;
        const rect = rectOf(el);
        if (!rect || rect.w <= 0 || rect.h <= 0) return null;
        return (
          <TwentyFirstIslandFrame
            key={node.id}
            node={node}
            asset={asset}
            rect={rect}
            interactive={interactive}
            fontFamily={doc.settings.fontFamily}
            onMeasuredHeight={onMeasuredHeight}
          />
        );
      })}
    </div>
  );
}
