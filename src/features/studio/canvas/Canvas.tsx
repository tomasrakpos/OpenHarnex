// Harnex Studio — live canvas.
//
// Isolation: the site renders into an <iframe sandbox="allow-same-origin">
// WITHOUT allow-scripts, so nothing inside the canvas can execute script
// (custom HTML is additionally DOMPurify-sanitized; user JS is never injected
// here). The editor manipulates the frame DOM from the parent via a React
// portal, and editor chrome (hover/selection outlines, handles, insertion
// lines) lives in a separate overlay layer that is never part of the render.

import DOMPurify from "dompurify";
import { ArrowDown, ArrowUp, CopyPlus, Move, RotateCw, Trash2 } from "lucide-react";
import * as React from "react";
import { createPortal } from "react-dom";
import { GlassButton } from "@/components/ui/glass-button";
import { resolveDecl, setProps } from "../engine/document";
import { getDef, TEMPLATES, type RenderContext } from "../engine/registry";
import { componentRuntimeCss, generateNodeCss } from "../engine/render";
import { sanitizeStylesheet } from "../engine/sanitize";
import type { StudioDocument } from "../engine/types";
import { useStudioT } from "../i18n";
import { applyStudioStyles, useDisplayedDoc, useStudioStore } from "../state/store";
import { CanvasNode, CanvasRenderContext } from "./CanvasNode";
import { canvasPad, deviceWidth, fitZoom } from "./fit";
import { computeDrop, elementFor, getDragPayload, rectOf, setDragPayload, type DropTarget, type Rect } from "./dnd";

// Allow inline styles in custom HTML but strip url()/expression vectors.
let hookInstalled = false;
function ensureDomPurifyHook() {
  if (hookInstalled) return;
  hookInstalled = true;
  DOMPurify.addHook("uponSanitizeAttribute", (_node, data) => {
    if (data.attrName === "style" && /url\s*\(|expression|javascript:|@import|behavior/i.test(data.attrValue)) {
      data.keepAttr = false;
    }
  });
}

/** DOMPurify for the Custom HTML component (canvas + export). */
export function sanitizeCustomHtml(html: string): string {
  ensureDomPurifyHook();
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true, svg: true },
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "base", "meta", "link"],
  });
}

const FRAME_SRC = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>';

function collectFontFaces(): string {
  const out: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // cross-origin sheet
    }
    const base = sheet.href ?? window.location.href;
    for (const rule of Array.from(rules)) {
      if (rule.constructor.name === "CSSFontFaceRule" || rule.cssText.startsWith("@font-face")) {
        out.push(
          rule.cssText.replace(/url\((['"]?)([^'")]+)\1\)/g, (_m, _q, url: string) => {
            try {
              return `url("${new URL(url, base).href}")`;
            } catch {
              return `url("${url}")`;
            }
          }),
        );
      }
    }
  }
  return out.join("\n");
}

function helperCss(dropLabel: string, emptyLabel: string, viewportMin: number, bodyBg: string, showOutlines: boolean, canvasTool: string): string {
  const q = (s: string) => JSON.stringify(s);
  return `
html { background: ${bodyBg}; }
body { min-height: 0 !important; cursor: ${canvasTool === "pan" ? "grab" : canvasTool === "move" ? "move" : "default"}; }
.hs-page { min-height: ${Math.round(viewportMin)}px !important; }
* { user-select: none; -webkit-user-select: none; }
img, a, svg { -webkit-user-drag: none; }
a, button, summary, input, textarea, label, select { cursor: ${canvasTool === "pan" ? "grab" : canvasTool === "move" ? "move" : "default"} !important; }
${showOutlines ? `[data-hs-id]:not([data-hs-id="page"]) { outline: 1px dashed rgba(90, 69, 242, 0.34); outline-offset: -1px; }` : ""}
[data-hs-empty] { min-height: 72px; position: relative; outline: 1.5px dashed rgba(234, 88, 12, 0.4); outline-offset: -4px; }
[data-hs-empty]::after { content: ${q(dropLabel)}; position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font: 500 12px/1.2 system-ui, sans-serif; color: rgba(234, 88, 12, 0.75); pointer-events: none; }
[data-hs-empty="page"] { outline: none; }
[data-hs-empty="page"]::after { content: ${q(emptyLabel)}; font-size: 15px; color: rgba(92, 100, 120, 0.8); padding-bottom: 56px; }
[data-hs-editing] { user-select: text !important; -webkit-user-select: text !important; cursor: text !important; outline: 2px solid #ea580c !important; outline-offset: 3px; }
[data-hs-editing] * { user-select: text !important; }
`;
}

export interface CanvasContextMenuRequest {
  x: number;
  y: number;
}

export function Canvas({
  onContextMenu,
  onKeyDown,
  fitSignal,
}: {
  onContextMenu: (req: CanvasContextMenuRequest) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  fitSignal: number;
}) {
  const t = useStudioT();
  const doc = useDisplayedDoc();
  const breakpoint = useStudioStore((s) => s.breakpoint);
  const aiOpen = useStudioStore((s) => s.aiOpen);
  const zoom = useStudioStore((s) => s.zoom);
  const canvasTool = useStudioStore((s) => s.canvasTool);
  const showOutlines = useStudioStore((s) => s.showOutlines);
  const animationPreview = useStudioStore((s) => s.animationPreview);
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const [idoc, setIdoc] = React.useState<Document | null>(null);
  const [contentHeight, setContentHeight] = React.useState(800);
  const [viewportH, setViewportH] = React.useState(800);
  const [layoutTick, setLayoutTick] = React.useState(0);
  const [drop, setDrop] = React.useState<DropTarget | null>(null);
  const [fonts] = React.useState(collectFontFaces);

  const frameW = deviceWidth(doc.settings, breakpoint);
  const viewportMin = Math.max(400, (viewportH - 80) / zoom);
  const frameH = Math.max(viewportMin, contentHeight);

  const renderCtx = React.useMemo<RenderContext>(() => ({ mode: "canvas", sanitizeHtml: sanitizeCustomHtml }), []);

  // ---- iframe bootstrap ---------------------------------------------------
  const onFrameLoad = React.useCallback(() => {
    const frameDoc = iframeRef.current?.contentDocument;
    if (frameDoc) setIdoc(frameDoc);
  }, []);

  // Fallback: the srcdoc may finish loading before React attaches onLoad, and
  // some environments never fire it. Adopt the frame document if it is ready
  // (or after a short grace period); a later real load re-targets the portal.
  React.useEffect(() => {
    const adopt = () => {
      const frameDoc = iframeRef.current?.contentDocument;
      if (frameDoc?.body) setIdoc((current) => current ?? frameDoc);
    };
    const frameDoc = iframeRef.current?.contentDocument;
    if (frameDoc?.readyState === "complete" && frameDoc.URL === "about:srcdoc") adopt();
    const timer = setTimeout(adopt, 400);
    return () => clearTimeout(timer);
  }, []);

  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight));
    ro.observe(el);
    setViewportH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  // Fit-to-width zoom. While `autoFit` is on (default, and after "Fit"), the
  // frame follows the available width: window resize, panel open/close and
  // breakpoint changes. Any manual zoom turns it off until Fit is pressed.
  const autoFit = useStudioStore((s) => s.autoFit);
  const [scrollW, setScrollW] = React.useState(0);
  const pad = canvasPad(scrollW);
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScrollW(el.clientWidth));
    ro.observe(el);
    setScrollW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  React.useEffect(() => {
    if (fitSignal) useStudioStore.getState().setAutoFit(true);
  }, [fitSignal]);
  React.useEffect(() => {
    if (!autoFit || scrollW <= 0) return;
    useStudioStore.getState().applyFitZoom(fitZoom(scrollW, frameW));
  }, [autoFit, scrollW, frameW]);

  // Pinch (touch) and Ctrl/⌘ + wheel / trackpad-pinch zoom, on the canvas
  // background and inside the frame. Inside the frame, pointer coordinates are
  // in unscaled frame pixels, so distances are converted back to screen space.
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const targets: { node: EventTarget; inFrame: boolean }[] = [{ node: el, inFrame: false }];
    if (idoc) targets.push({ node: idoc, inFrame: true });
    let pinch: { d0: number; z0: number } | null = null;
    const dist = (e: TouchEvent, inFrame: boolean) => {
      const a = e.touches[0]!;
      const b = e.touches[1]!;
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      return inFrame ? d * useStudioStore.getState().zoom : d;
    };
    const cleanups: (() => void)[] = [];
    for (const { node, inFrame } of targets) {
      const onWheel = (ev: Event) => {
        const e = ev as WheelEvent;
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const z = useStudioStore.getState().zoom;
        useStudioStore.getState().setZoom(z * Math.exp(-e.deltaY * 0.0025));
      };
      const onTouchStart = (ev: Event) => {
        const e = ev as TouchEvent;
        if (e.touches.length === 2) pinch = { d0: dist(e, inFrame), z0: useStudioStore.getState().zoom };
      };
      const onTouchMove = (ev: Event) => {
        const e = ev as TouchEvent;
        if (!pinch || e.touches.length !== 2) return;
        e.preventDefault();
        const d = dist(e, inFrame);
        if (pinch.d0 > 0) useStudioStore.getState().setZoom(pinch.z0 * (d / pinch.d0));
      };
      const onTouchEnd = (ev: Event) => {
        if ((ev as TouchEvent).touches.length < 2) pinch = null;
      };
      node.addEventListener("wheel", onWheel, { passive: false });
      node.addEventListener("touchstart", onTouchStart, { passive: true });
      node.addEventListener("touchmove", onTouchMove, { passive: false });
      node.addEventListener("touchend", onTouchEnd);
      node.addEventListener("touchcancel", onTouchEnd);
      cleanups.push(() => {
        node.removeEventListener("wheel", onWheel);
        node.removeEventListener("touchstart", onTouchStart);
        node.removeEventListener("touchmove", onTouchMove);
        node.removeEventListener("touchend", onTouchEnd);
        node.removeEventListener("touchcancel", onTouchEnd);
      });
    }
    return () => cleanups.forEach((fn) => fn());
  }, [idoc]);

  // Content height + overlay relayout
  React.useEffect(() => {
    if (!idoc) return;
    const body = idoc.body;
    const measure = () => {
      setContentHeight(Math.ceil(body.getBoundingClientRect().height));
      setLayoutTick((n) => n + 1);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(body);
    const onLoad = () => measure();
    idoc.addEventListener("load", onLoad, true);
    void idoc.fonts?.ready.then(measure);
    measure();
    return () => {
      ro.disconnect();
      idoc.removeEventListener("load", onLoad, true);
    };
  }, [idoc]);

  React.useEffect(() => {
    const id = requestAnimationFrame(() => setLayoutTick((n) => n + 1));
    return () => cancelAnimationFrame(id);
  }, [doc, breakpoint, zoom]);

  // ---- interactions inside the frame ------------------------------------
  const zoomRef = React.useRef(zoom);
  zoomRef.current = zoom;
  const onContextMenuRef = React.useRef(onContextMenu);
  onContextMenuRef.current = onContextMenu;
  const onKeyDownRef = React.useRef(onKeyDown);
  onKeyDownRef.current = onKeyDown;

  React.useEffect(() => {
    if (!idoc) return;
    const store = useStudioStore;
    const docNow = () => {
      const s = store.getState();
      return s.aiDraft ? (s.aiDraft.showBefore ? s.aiDraft.before : s.aiDraft.after) : s.doc;
    };
    const idOf = (target: EventTarget | null): string | null => {
      const el = target instanceof (idoc.defaultView?.Element ?? Element) ? (target as Element) : null;
      return el?.closest("[data-hs-id]")?.getAttribute("data-hs-id") ?? null;
    };
    const inEditing = (target: EventTarget | null) =>
      !!(target as Element | null)?.closest?.("[data-hs-editing]");

    let press: { x: number; y: number; sx: number; sy: number; ids: string[]; alt: boolean } | null = null;
    let moving = false;
    let panning: { x: number; y: number; sl: number; st: number } | null = null;
    let freeMove: {
      ids: string[];
      startX: number;
      startY: number;
      bases: { id: string; left: number; top: number; pos: string }[];
    } | null = null;

    const commitEdit = (cancel: boolean) => {
      const s = store.getState();
      const id = s.editingTextId;
      if (!id) return;
      const node = s.doc.nodes[id];
      const el = elementFor(idoc, id);
      const prop = node ? getDef(node.type)?.textProp : undefined;
      if (!cancel && node && el && prop) {
        const text = el.innerText.replace(/\n+$/, "");
        if (text !== node.props[prop]) s.commit((d) => setProps(d, id, { [prop]: text }));
      }
      s.setEditingText(null);
    };

    const onMouseMove = (e: MouseEvent) => {
      const s = store.getState();
      if (panning && scrollRef.current) {
        scrollRef.current.scrollLeft = panning.sl - (e.screenX - panning.x);
        scrollRef.current.scrollTop = panning.st - (e.screenY - panning.y);
        return;
      }
      if (freeMove) {
        const dxRaw = (e.screenX - freeMove.startX) / zoomRef.current;
        const dyRaw = (e.screenY - freeMove.startY) / zoomRef.current;
        const snap = s.snapGrid && !e.shiftKey ? 4 : 1;
        const dx = Math.round(dxRaw / snap) * snap;
        const dy = Math.round(dyRaw / snap) * snap;
        s.commit(
          (d) => {
            let next = d;
            for (const b of freeMove!.bases) {
              const patch: Record<string, string> = {
                left: `${Math.round(b.left + dx)}px`,
                top: `${Math.round(b.top + dy)}px`,
              };
              if (b.pos === "static") patch.position = "relative";
              next = applyStudioStyles(next, [b.id], s.breakpoint, "default", patch, s.responsiveOverride);
            }
            return next;
          },
          { coalesce: `free-move-${freeMove.ids.join(",")}` },
        );
        return;
      }
      if (press && !moving && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4 && !s.aiDraft) {
        const movable = press.ids.filter((id) => id !== s.doc.rootId && !s.doc.nodes[id]?.locked);
        if (movable.length) {
          const firstDecl = resolveDecl(s.doc.nodes[movable[0]!]!, s.breakpoint, "default");
          const shouldFreeMove =
            s.canvasTool === "move" ||
            press.alt ||
            firstDecl.position === "absolute" ||
            firstDecl.position === "fixed";
          if (shouldFreeMove) {
            freeMove = {
              ids: movable,
              startX: press.sx,
              startY: press.sy,
              bases: movable.map((id) => {
                const decl = resolveDecl(s.doc.nodes[id]!, s.breakpoint, "default");
                return {
                  id,
                  left: parseFloat(decl.left ?? "0") || 0,
                  top: parseFloat(decl.top ?? "0") || 0,
                  pos: decl.position ?? "static",
                };
              }),
            };
            s.setHover(null);
            return;
          }
          moving = true;
          setDragPayload({ kind: "move", ids: movable });
          s.setHover(null);
        } else press = null;
      }
      if (moving) {
        const payload = getDragPayload();
        if (payload) setDrop(computeDrop(s.doc, idoc, idOf(e.target), e.pageX, e.pageY, payload));
        return;
      }
      if (!s.editingTextId) s.setHover(idOf(e.target));
    };

    const onMouseDown = (e: MouseEvent) => {
      const s = store.getState();
      if (e.button === 1 || (e.button === 0 && s.canvasTool === "pan")) {
        if (scrollRef.current) {
          e.preventDefault();
          panning = { x: e.screenX, y: e.screenY, sl: scrollRef.current.scrollLeft, st: scrollRef.current.scrollTop };
        }
        return;
      }
      if (e.button !== 0) return;
      if (inEditing(e.target)) return;
      if (s.editingTextId) commitEdit(false);
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur?.();
      const id = idOf(e.target) ?? s.doc.rootId;
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        s.select([id], "toggle");
        return;
      }
      if (!s.selection.includes(id)) s.select([id]);
      press = { x: e.clientX, y: e.clientY, sx: e.screenX, sy: e.screenY, ids: store.getState().selection, alt: e.altKey };
    };

    const onMouseUp = () => {
      const s = store.getState();
      if (moving) {
        const payload = getDragPayload();
        setDrop((current) => {
          if (current && payload?.kind === "move") s.move(payload.ids, current.parentId, current.index);
          return null;
        });
        setDragPayload(null);
      }
      press = null;
      moving = false;
      freeMove = null;
      panning = null;
    };

    const onClick = (e: MouseEvent) => {
      if (!inEditing(e.target)) e.preventDefault();
    };

    const onDblClick = (e: MouseEvent) => {
      const s = store.getState();
      const id = idOf(e.target);
      if (!id || s.aiDraft) return;
      const node = s.doc.nodes[id];
      if (!node || node.locked || !getDef(node.type)?.textProp) return;
      s.select([id]);
      s.setEditingText(id);
    };

    const onCtx = (e: MouseEvent) => {
      e.preventDefault();
      const s = store.getState();
      const id = idOf(e.target) ?? s.doc.rootId;
      if (!s.selection.includes(id)) s.select([id]);
      const frame = iframeRef.current?.getBoundingClientRect();
      if (!frame) return;
      onContextMenuRef.current({ x: frame.left + e.clientX * zoomRef.current, y: frame.top + e.clientY * zoomRef.current });
    };

    const onDragOver = (e: DragEvent) => {
      const payload = getDragPayload();
      if (!payload) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = payload.kind === "move" ? "move" : "copy";
      setDrop(computeDrop(docNow(), idoc, idOf(e.target), e.pageX, e.pageY, payload));
    };
    const onDragLeave = (e: DragEvent) => {
      if (!e.relatedTarget) setDrop(null);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      const payload = getDragPayload();
      const s = store.getState();
      const target = payload ? computeDrop(s.doc, idoc, idOf(e.target), e.pageX, e.pageY, payload) : null;
      setDrop(null);
      setDragPayload(null);
      if (!payload || !target) return;
      if (payload.kind === "spec") s.insert(payload.spec, target.parentId, target.index);
      else s.move(payload.ids, target.parentId, target.index);
    };

    const onKey = (e: KeyboardEvent) => {
      const s = store.getState();
      if (s.editingTextId) {
        if (e.key === "Escape") {
          e.preventDefault();
          commitEdit(true);
        } else if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          commitEdit(false);
        }
        return;
      }
      onKeyDownRef.current(e);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (inEditing(e.target)) commitEdit(false);
    };
    const onLeave = () => store.getState().setHover(null);
    const onSubmit = (e: Event) => e.preventDefault();
    // Paste as plain text while editing.
    const onPaste = (e: ClipboardEvent) => {
      if (!inEditing(e.target)) return;
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain") ?? "";
      idoc.execCommand("insertText", false, text);
    };

    idoc.addEventListener("mousemove", onMouseMove);
    idoc.addEventListener("mousedown", onMouseDown);
    idoc.addEventListener("mouseup", onMouseUp);
    window.addEventListener("mouseup", onMouseUp);
    idoc.addEventListener("click", onClick, true);
    idoc.addEventListener("dblclick", onDblClick);
    idoc.addEventListener("contextmenu", onCtx);
    idoc.addEventListener("dragover", onDragOver);
    idoc.addEventListener("dragleave", onDragLeave);
    idoc.addEventListener("drop", onDrop);
    idoc.addEventListener("keydown", onKey);
    idoc.addEventListener("focusout", onFocusOut);
    idoc.documentElement.addEventListener("mouseleave", onLeave);
    idoc.addEventListener("submit", onSubmit, true);
    idoc.addEventListener("paste", onPaste);
    return () => {
      idoc.removeEventListener("mousemove", onMouseMove);
      idoc.removeEventListener("mousedown", onMouseDown);
      idoc.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("mouseup", onMouseUp);
      idoc.removeEventListener("click", onClick, true);
      idoc.removeEventListener("dblclick", onDblClick);
      idoc.removeEventListener("contextmenu", onCtx);
      idoc.removeEventListener("dragover", onDragOver);
      idoc.removeEventListener("dragleave", onDragLeave);
      idoc.removeEventListener("drop", onDrop);
      idoc.removeEventListener("keydown", onKey);
      idoc.removeEventListener("focusout", onFocusOut);
      idoc.documentElement.removeEventListener("mouseleave", onLeave);
      idoc.removeEventListener("submit", onSubmit, true);
      idoc.removeEventListener("paste", onPaste);
    };
  }, [idoc]);

  // Focus + select text when inline editing starts.
  const editingTextId = useStudioStore((s) => s.editingTextId);
  React.useEffect(() => {
    if (!idoc || !editingTextId) return;
    const id = requestAnimationFrame(() => {
      const el = elementFor(idoc, editingTextId);
      if (!el) return;
      el.focus();
      const range = idoc.createRange();
      range.selectNodeContents(el);
      const sel = idoc.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    });
    return () => cancelAnimationFrame(id);
  }, [idoc, editingTextId]);

  // Keep the selected element in view when selected from Layers.
  const selection = useStudioStore((s) => s.selection);
  React.useEffect(() => {
    if (!idoc || selection.length !== 1 || !scrollRef.current) return;
    const el = elementFor(idoc, selection[0]!);
    const frame = iframeRef.current;
    if (!el || !frame) return;
    const r = el.getBoundingClientRect();
    const f = frame.getBoundingClientRect();
    const top = f.top + r.top * zoom;
    const bottom = f.top + r.bottom * zoom;
    const view = scrollRef.current.getBoundingClientRect();
    if (top < view.top || bottom > view.bottom) {
      scrollRef.current.scrollBy({ top: top - view.top - 80, behavior: "smooth" });
    }
  }, [selection, idoc, zoom]);

  // Library drag over the area outside the frame should not show a stale line.
  React.useEffect(() => {
    const end = () => setDrop(null);
    window.addEventListener("dragend", end);
    window.addEventListener("drop", end);
    return () => {
      window.removeEventListener("dragend", end);
      window.removeEventListener("drop", end);
    };
  }, []);

  const nodeCss = React.useMemo(
    () => generateNodeCss(doc, { mode: "canvas", animationPreview: animationPreview ?? undefined }),
    [doc, animationPreview],
  );
  const runtimeCss = React.useMemo(() => componentRuntimeCss(doc), [doc.settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const userCss = React.useMemo(() => sanitizeStylesheet(doc.settings.customCss), [doc.settings.customCss]);
  const helper = helperCss(t("studio.canvas.dropHere"), t("studio.canvas.empty"), viewportMin, doc.settings.bodyBackground, showOutlines, canvasTool);
  const isPageEmpty = (doc.nodes[doc.rootId]?.children.length ?? 0) === 0;

  return (
    <div
      ref={scrollRef}
      className={`studio-canvas-bg hx-scroll relative h-full min-w-0 flex-1 overflow-auto ${canvasTool === "pan" ? "cursor-grab active:cursor-grabbing" : ""}`}
      onMouseDown={(e) => {
        if (canvasTool === "pan" && scrollRef.current) {
          const el = scrollRef.current;
          const start = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop };
          const move = (ev: MouseEvent) => {
            el.scrollLeft = start.sl - (ev.clientX - start.x);
            el.scrollTop = start.st - (ev.clientY - start.y);
          };
          const up = () => {
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
          };
          window.addEventListener("mousemove", move);
          window.addEventListener("mouseup", up);
          return;
        }
        if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.canvasPad) useStudioStore.getState().select([]);
      }}
    >
      <div
        data-canvas-pad="1"
        className={`flex min-h-full justify-center ${
          // Room to scroll the end of the page above the bottom dock: the bar + its "AI" chip normally, the dock on
          // phones / in the Mobile template (two rows), and the whole AI chat box while it is open.
          aiOpen
            ? "pb-[calc(19rem+env(safe-area-inset-bottom,0px))]! @max-[640px]:pb-[calc(19rem+env(safe-area-inset-bottom,0px))]!"
            : breakpoint === "mobile"
              ? "pb-[calc(10rem+env(safe-area-inset-bottom,0px))]! @max-[640px]:pb-[calc(10rem+env(safe-area-inset-bottom,0px))]!"
              : "@max-[640px]:pb-[calc(10rem+env(safe-area-inset-bottom,0px))]!"
        }`}
        style={{ minWidth: frameW * zoom + pad * 2, padding: `${pad}px ${pad}px ${pad + 84}px` }}
      >
        <div className="relative shrink-0" style={{ width: frameW * zoom, height: frameH * zoom }}>
          <div
            className="absolute left-0 top-0"
            style={{ width: frameW, height: frameH, transform: `scale(${zoom})`, transformOrigin: "0 0" }}
          >
            <iframe
              ref={iframeRef}
              title="Harnex Studio canvas"
              sandbox="allow-same-origin"
              srcDoc={FRAME_SRC}
              onLoad={onFrameLoad}
              className="block rounded-[4px] bg-white shadow-[0_1px_3px_rgba(0,0,0,0.08),0_12px_32px_-16px_rgba(0,0,0,0.18),0_0_0_1px_var(--border)]"
              style={{ width: frameW, height: frameH, border: 0 }}
            />
            {idoc
              ? createPortal(
                  <>
                    <style>{fonts}</style>
                    <style>{runtimeCss}</style>
                    <style>{nodeCss}</style>
                    <style>{userCss}</style>
                    <style>{helper}</style>
                  </>,
                  idoc.head,
                )
              : null}
            {idoc
              ? createPortal(
                  <CanvasRenderContext.Provider value={renderCtx}>
                    <CanvasNode id={doc.rootId} />
                  </CanvasRenderContext.Provider>,
                  idoc.body,
                )
              : null}
            <Overlay idoc={idoc} doc={doc} zoom={zoom} tick={layoutTick} drop={drop} isPageEmpty={isPageEmpty} />
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Overlay (editor chrome — never rendered into the site)
// ---------------------------------------------------------------------------
type ResizeDir = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";

function Overlay({
  idoc,
  doc,
  zoom,
  tick,
  drop,
  isPageEmpty,
}: {
  idoc: Document | null;
  doc: StudioDocument;
  zoom: number;
  tick: number;
  drop: DropTarget | null;
  isPageEmpty: boolean;
}) {
  const t = useStudioT();
  const selection = useStudioStore((s) => s.selection);
  const hoverId = useStudioStore((s) => s.hoverId);
  const editingTextId = useStudioStore((s) => s.editingTextId);
  const snapGrid = useStudioStore((s) => s.snapGrid);
  const bp = useStudioStore((s) => s.breakpoint);
  const aiTouched = useStudioStore((s) => (s.aiDraft && !s.aiDraft.showBefore ? s.aiDraft.touched : null));
  const [hud, setHud] = React.useState<string | null>(null);

  const rectFor = React.useCallback(
    (id: string): Rect | null => {
      if (!idoc) return null;
      const el = elementFor(idoc, id);
      if (!el) return null;
      const r = rectOf(el);
      return r.w === 0 && r.h === 0 ? null : r;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [idoc, tick, doc],
  );

  const inv = 1 / zoom;
  const hoverRect = hoverId && !selection.includes(hoverId) ? rectFor(hoverId) : null;
  const selected = selection.map((id) => ({ id, rect: rectFor(id) })).filter((s): s is { id: string; rect: Rect } => !!s.rect);
  const single = selected.length === 1 ? selected[0]! : null;
  const singleNode = single ? doc.nodes[single.id] : null;
  const canManipulate = !!singleNode && singleNode.type !== "page" && !singleNode.locked && !editingTextId;
  const singleDecl = singleNode ? resolveDecl(singleNode, bp, "default") : {};
  const isAbs = singleDecl.position === "absolute";

  const startResize = (dir: ResizeDir) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (!single || !singleNode) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const decl0 = resolveDecl(singleNode, bp, "default");
    const start = {
      x: e.clientX,
      y: e.clientY,
      w: single.rect.w,
      h: single.rect.h,
      left: parseFloat(decl0.left ?? "0") || 0,
      top: parseFloat(decl0.top ?? "0") || 0,
      pos: decl0.position ?? "static",
    };
    const id = single.id;
    const move = (ev: PointerEvent) => {
      const snap = snapGrid && !ev.shiftKey ? 4 : 1;
      const dx = (ev.clientX - start.x) / zoom;
      const dy = (ev.clientY - start.y) / zoom;
      let w = start.w;
      let h = start.h;
      let leftDelta = 0;
      let topDelta = 0;
      if (dir.includes("e")) w = Math.max(12, Math.round((start.w + dx) / snap) * snap);
      if (dir.includes("w")) {
        w = Math.max(12, Math.round((start.w - dx) / snap) * snap);
        leftDelta = start.w - w;
      }
      if (dir.includes("s")) h = Math.max(12, Math.round((start.h + dy) / snap) * snap);
      if (dir.includes("n")) {
        h = Math.max(12, Math.round((start.h - dy) / snap) * snap);
        topDelta = start.h - h;
      }
      if ((dir === "nw" || dir === "ne" || dir === "sw" || dir === "se") && ev.shiftKey && start.w > 0) {
        h = Math.max(12, Math.round((w / start.w) * start.h));
      }
      const patch: Record<string, string> = {};
      if (dir.includes("e") || dir.includes("w")) patch.width = `${w}px`;
      if (dir.includes("n") || dir.includes("s")) patch.height = `${h}px`;
      if (leftDelta !== 0 && (start.pos === "absolute" || start.pos === "relative" || start.pos === "fixed")) {
        patch.left = `${Math.round(start.left + leftDelta)}px`;
      }
      if (topDelta !== 0 && (start.pos === "absolute" || start.pos === "relative" || start.pos === "fixed")) {
        patch.top = `${Math.round(start.top + topDelta)}px`;
      }
      setHud(`${w} × ${h}px`);
      const sNow = useStudioStore.getState();
      sNow.commit((d) => applyStudioStyles(d, [id], bp, "default", patch, sNow.responsiveOverride), { coalesce: `resize-${id}` });
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setHud(null);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const startFreeMoveGrip = (e: React.PointerEvent<HTMLElement>) => {
    if (!single || !singleNode) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const decl0 = resolveDecl(singleNode, bp, "default");
    const baseLeft = parseFloat(decl0.left ?? "0") || 0;
    const baseTop = parseFloat(decl0.top ?? "0") || 0;
    const pos = decl0.position ?? "static";
    const startX = e.clientX;
    const startY = e.clientY;
    const id = single.id;
    const move = (ev: PointerEvent) => {
      const snap = snapGrid && !ev.shiftKey ? 4 : 1;
      const dx = Math.round(((ev.clientX - startX) / zoom) / snap) * snap;
      const dy = Math.round(((ev.clientY - startY) / zoom) / snap) * snap;
      const patch: Record<string, string> = {
        left: `${Math.round(baseLeft + dx)}px`,
        top: `${Math.round(baseTop + dy)}px`,
      };
      if (pos === "static") patch.position = "relative";
      setHud(`X ${Math.round(baseLeft + dx)} · Y ${Math.round(baseTop + dy)}`);
      const sNow = useStudioStore.getState();
      sNow.commit((d) => applyStudioStyles(d, [id], bp, "default", patch, sNow.responsiveOverride), { coalesce: `grip-move-${id}` });
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setHud(null);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const startRotate = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!single) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const boxEl = target.parentElement;
    const boxRect = boxEl?.getBoundingClientRect();
    if (!boxRect) return;
    const cx = boxRect.left + boxRect.width / 2;
    const cy = boxRect.top + boxRect.height / 2;
    const id = single.id;
    const move = (ev: PointerEvent) => {
      const rawDeg = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
      const deg = ev.shiftKey ? Math.round(rawDeg / 15) * 15 : Math.round(rawDeg);
      const normalized = ((deg + 180) % 360 + 360) % 360 - 180;
      setHud(`${normalized}°`);
      const sNow = useStudioStore.getState();
      sNow.commit(
        (d) => applyStudioStyles(d, [id], bp, "default", { rotate: normalized === 0 ? null : `${normalized}deg` }, sNow.responsiveOverride),
        { coalesce: `rotate-${id}` },
      );
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setHud(null);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const startRadius = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!single || !singleNode) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const decl0 = resolveDecl(singleNode, bp, "default");
    const startR = parseFloat(decl0["border-radius"] ?? "0") || 0;
    const startX = e.clientX;
    const id = single.id;
    const maxR = Math.round(Math.min(single.rect.w, single.rect.h) / 2);
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / zoom;
      const nextR = Math.max(0, Math.min(maxR, Math.round(startR + dx)));
      setHud(`R ${nextR}px`);
      const sNow = useStudioStore.getState();
      sNow.commit((d) => applyStudioStyles(d, [id], bp, "default", { "border-radius": `${nextR}px` }, sNow.responsiveOverride), { coalesce: `radius-${id}` });
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setHud(null);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const box = (r: Rect, style: React.CSSProperties, key: string) => (
    <div
      key={key}
      className="pointer-events-none absolute"
      style={{ left: r.x, top: r.y, width: r.w, height: r.h, ...style }}
    />
  );
  const handle = (cls: string, dir: ResizeDir, style: React.CSSProperties, label: string) => (
    <div
      role="separator"
      aria-label={label}
      onPointerDown={startResize(dir)}
      className={`pointer-events-auto absolute rounded-full border bg-white shadow-xs transition-transform hover:scale-125 ${cls}`}
      style={{ width: 9 * inv, height: 9 * inv, borderWidth: 1.5 * inv, borderColor: "var(--primary)", ...style }}
    />
  );

  const starterIds = ["hero-split", "navbar-glass", "bento-grid", "contact-form", "comparison-table"];
  const starters = TEMPLATES.filter((tpl) => starterIds.includes(tpl.id));
  const store = useStudioStore.getState();

  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      {isPageEmpty ? (
        <div className="pointer-events-auto absolute inset-x-0 top-[54%] flex flex-wrap items-center justify-center gap-2 px-6">
          {starters.map((tpl) => (
            <GlassButton
              key={tpl.id}
              variant="pill"
              size="sm"
              onClick={() => store.insert(tpl.build(), doc.rootId)}
            >
              + {tpl.label}
            </GlassButton>
          ))}
        </div>
      ) : null}
      {aiTouched?.map((id) => {
        const r = rectFor(id);
        return r
          ? box(r, { outline: `${2 * inv}px solid var(--success)`, outlineOffset: 2 * inv, background: "color-mix(in oklab, var(--success) 6%, transparent)" }, `ai-${id}`)
          : null;
      })}
      {hoverRect ? box(hoverRect, { outline: `${1 * inv}px solid color-mix(in oklab, var(--primary) 70%, transparent)` }, "hover") : null}
      {selected.map(({ id, rect }) => (
        <React.Fragment key={id}>
          {box(rect, { outline: `${1.5 * inv}px solid var(--primary)` }, `sel-${id}`)}
          {!canManipulate ? (
            <div
              className="absolute whitespace-nowrap rounded-full bg-[var(--primary)] px-2 py-0.5 text-[11px] font-medium text-white shadow-sm"
              style={{
                left: rect.x,
                top: rect.y < 24 * inv ? rect.y + 4 * inv : rect.y - 4 * inv,
                transform: `scale(${inv}) translateY(${rect.y < 24 * inv ? "0" : "-100%"})`,
                transformOrigin: "0 0",
              }}
            >
              {doc.nodes[id]?.locked ? "🔒 " : ""}
              {doc.nodes[id]?.name}
            </div>
          ) : null}
        </React.Fragment>
      ))}
      {single && canManipulate ? (
        <div className="absolute" style={{ left: single.rect.x, top: single.rect.y, width: single.rect.w, height: single.rect.h }}>
          {/* Floating mini-toolbar above selected element */}
          <div
            className="pointer-events-auto absolute left-0 flex items-center gap-0.5 whitespace-nowrap rounded-full border border-foreground/10 bg-[var(--surface-1)]/94 px-1.5 py-0.5 shadow-lg backdrop-blur-md"
            style={{
              top: single.rect.y < 46 * inv ? single.rect.h + 8 * inv : -8 * inv,
              transform: `scale(${inv}) translateY(${single.rect.y < 46 * inv ? "0" : "-100%"})`,
              transformOrigin: "0 0",
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <span className="max-w-[110px] truncate px-1.5 text-[11px] font-semibold text-[var(--primary)]">
              {singleNode.name}
            </span>
            <button
              type="button"
              title="Drag to move freely anywhere"
              aria-label="Drag to move freely"
              onPointerDown={startFreeMoveGrip}
              className="grid size-6 cursor-move place-items-center rounded-full text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground"
            >
              <Move className="size-3" />
            </button>
            <button
              type="button"
              title={t("studio.tool.moveUp")}
              aria-label={t("studio.tool.moveUp")}
              onClick={() => store.reorderSelection("up")}
              className="grid size-6 place-items-center rounded-full text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground"
            >
              <ArrowUp className="size-3" />
            </button>
            <button
              type="button"
              title={t("studio.tool.moveDown")}
              aria-label={t("studio.tool.moveDown")}
              onClick={() => store.reorderSelection("down")}
              className="grid size-6 place-items-center rounded-full text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground"
            >
              <ArrowDown className="size-3" />
            </button>
            <button
              type="button"
              title={t("studio.ctx.duplicate")}
              aria-label={t("studio.ctx.duplicate")}
              onClick={store.duplicateSelection}
              className="grid size-6 place-items-center rounded-full text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground"
            >
              <CopyPlus className="size-3" />
            </button>
            <GlassButton variant="pill" size="xs" active={isAbs} title={t("studio.tool.freePos")} onClick={store.toggleAbsolutePosition}>
              {isAbs ? "Free" : "Flow"}
            </GlassButton>
            <button
              type="button"
              title={t("studio.ctx.delete")}
              aria-label={t("studio.ctx.delete")}
              onClick={store.removeSelection}
              className="grid size-6 place-items-center rounded-full text-[var(--destructive)] transition-colors hover:bg-[var(--destructive-soft)]"
            >
              <Trash2 className="size-3" />
            </button>
          </div>

          {/* Live dimension / coordinate / angle HUD */}
          {hud ? (
            <div
              className="absolute left-1/2 -bottom-6 -translate-x-1/2 whitespace-nowrap rounded-full bg-[var(--primary)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-white shadow-sm"
              style={{ transform: `translateX(-50%) scale(${inv})`, transformOrigin: "50% 0" }}
            >
              {hud}
            </div>
          ) : null}

          {/* Rotation stem + handle */}
          <div
            className="pointer-events-none absolute left-1/2 bg-[var(--primary)]"
            style={{ width: 1.5 * inv, height: 14 * inv, top: -14 * inv, marginLeft: -0.75 * inv }}
          />
          <div
            role="slider"
            aria-label="Rotate element"
            aria-valuenow={parseFloat(singleDecl.rotate ?? "0") || 0}
            title="Drag to rotate (Shift = 15° snap)"
            onPointerDown={startRotate}
            className="pointer-events-auto absolute left-1/2 grid cursor-grab place-items-center rounded-full border bg-white text-[var(--primary)] shadow-xs active:cursor-grabbing"
            style={{ width: 14 * inv, height: 14 * inv, top: -24 * inv, marginLeft: -7 * inv, borderWidth: 1.5 * inv, borderColor: "var(--primary)" }}
          >
            <RotateCw style={{ width: 8 * inv, height: 8 * inv }} />
          </div>

          {/* Corner radius handle */}
          {single.rect.w > 48 && single.rect.h > 48 ? (
            <div
              role="slider"
              aria-label="Adjust corner radius"
              aria-valuenow={parseFloat(singleDecl["border-radius"] ?? "0") || 0}
              title="Drag horizontally to adjust corner radius"
              onPointerDown={startRadius}
              className="pointer-events-auto absolute cursor-ew-resize rounded-full border bg-white shadow-xs transition-transform hover:scale-125"
              style={{ width: 8 * inv, height: 8 * inv, left: 10 * inv, top: 10 * inv, borderWidth: 1.5 * inv, borderColor: "var(--primary)" }}
            />
          ) : null}

          {/* 8-point resize handles */}
          {handle("cursor-ns-resize", "n", { top: -4.5 * inv, left: "50%", marginLeft: -4.5 * inv }, "Resize top")}
          {handle("cursor-ns-resize", "s", { bottom: -4.5 * inv, left: "50%", marginLeft: -4.5 * inv }, "Resize height")}
          {handle("cursor-ew-resize", "w", { left: -4.5 * inv, top: "50%", marginTop: -4.5 * inv }, "Resize left")}
          {handle("cursor-ew-resize", "e", { right: -4.5 * inv, top: "50%", marginTop: -4.5 * inv }, "Resize width")}
          {handle("cursor-nwse-resize", "nw", { left: -4.5 * inv, top: -4.5 * inv }, "Resize top-left")}
          {handle("cursor-nesw-resize", "ne", { right: -4.5 * inv, top: -4.5 * inv }, "Resize top-right")}
          {handle("cursor-nesw-resize", "sw", { left: -4.5 * inv, bottom: -4.5 * inv }, "Resize bottom-left")}
          {handle("cursor-nwse-resize", "se", { right: -4.5 * inv, bottom: -4.5 * inv }, "Resize")}
        </div>
      ) : null}
      {drop ? (
        <>
          {box(drop.container, {
            outline: `${1.5 * inv}px dashed var(--primary)`,
            background: drop.line ? "transparent" : "color-mix(in oklab, var(--primary) 8%, transparent)",
          }, "drop-container")}
          {drop.line
            ? box(
                drop.line.w <= 2
                  ? { ...drop.line, x: drop.line.x - inv, w: 3 * inv }
                  : { ...drop.line, y: drop.line.y - inv, h: 3 * inv },
                { background: "var(--primary)", borderRadius: 9999, boxShadow: "0 0 0 1px white" },
                "drop-line",
              )
            : null}
        </>
      ) : null}
    </div>
  );
}
