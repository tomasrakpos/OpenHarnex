// Harnex Studio catalog — media component definitions.
//
// Pattern inspiration only: daisyUI comparison slider, Mantine Image,
// react-bits Masonry, Flowbite carousel (static grid variant).

import type { ComponentDef } from "../registry";
import { sanitizeMediaSrc } from "../sanitize";
import { h, type VNode } from "../vnode";
import { baseAttrs, iconSvg, LEAF_FIELDS_ID, num, readItems, str, youtubeId, TOKENS } from "./helpers";

// ---------------------------------------------------------------------------
// Image compare (before / after)
// ---------------------------------------------------------------------------
const imageCompareDef: ComponentDef = {
  type: "image-compare",
  label: "Before / After",
  category: "media",
  icon: "ArrowLeftRight",
  description: "Side-by-side comparison panels",
  keywords: ["compare", "before", "after", "slider", "images"],
  container: false,
  fields: [
    { key: "imageA", label: "Before image", kind: "media" },
    { key: "imageB", label: "After image", kind: "media" },
    { key: "labelA", label: "Left label", kind: "text" },
    { key: "labelB", label: "Right label", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "image-compare",
    props: {
      imageA: "https://images.unsplash.com/photo-1517336714731-489689fd1ca8?w=800&q=80",
      imageB: "https://images.unsplash.com/photo-1531297484001-80022131f5a1?w=800&q=80",
      labelA: "Before",
      labelB: "After",
    },
    styles: { base: { default: { display: "grid", "grid-template-columns": "1fr 1fr", gap: "14px", width: "100%" } } },
  }),
  render: (node) => {
    const a = sanitizeMediaSrc(node.props.imageA);
    const b = sanitizeMediaSrc(node.props.imageB);
    const panel = (src: string, label: string, alt: string): VNode =>
      h("figure", { style: "position:relative;margin:0;border-radius:16px;overflow:hidden;" }, [
        src
          ? h("img", { src, alt, loading: "lazy", style: "width:100%;aspect-ratio:4/3;object-fit:cover;display:block;" })
          : h("div", { style: `width:100%;aspect-ratio:4/3;background:${TOKENS.surface2};` }),
        ...(label
          ? [h("figcaption", { style: "position:absolute;top:10px;inset-inline-start:10px;padding:4px 11px;border-radius:9999px;background:rgba(11,16,32,0.72);color:#fff;font-size:11.5px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;backdrop-filter:blur(6px);" }, [label])]
          : []),
      ]);
    return h("div", baseAttrs(node), [panel(a, str(node.props.labelA, "Before"), "Before"), panel(b, str(node.props.labelB, "After"), "After")]);
  },
};

// ---------------------------------------------------------------------------
// Video embed (YouTube)
// ---------------------------------------------------------------------------
const videoEmbedDef: ComponentDef = {
  type: "video-embed",
  label: "Video Embed",
  category: "media",
  icon: "PlayCircle",
  description: "YouTube embed with privacy facade",
  keywords: ["video", "youtube", "embed", "player", "media"],
  container: false,
  fields: [
    { key: "url", label: "YouTube URL", kind: "url" },
    { key: "poster", label: "Cover image (optional)", kind: "media" },
    { key: "title", label: "Caption", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "video-embed",
    props: {
      url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
      poster: "",
      title: "Product tour",
    },
    styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "10px", width: "100%", "max-width": "720px" } } },
  }),
  render: (node) => {
    const url = str(node.props.url);
    const vid = youtubeId(url);
    const poster = sanitizeMediaSrc(node.props.poster);
    const cover = poster || (vid ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : "");
    const children: VNode["children"] = [];
    if (vid) {
      children.push(
        h("div", { style: "position:relative;aspect-ratio:16/9;border-radius:18px;overflow:hidden;background:#0b1020;" }, [
          h("img", { src: cover, alt: "", loading: "lazy", style: "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0.85;" }),
          h("div", { style: "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;" }, [
            h("span", { style: "display:inline-flex;align-items:center;justify-content:center;width:66px;height:66px;border-radius:9999px;background:rgba(255,255,255,0.92);color:#0b1020;box-shadow:0 14px 34px rgba(8,10,25,0.4);" }, [iconSvg("play", 26)]),
          ]),
          h("iframe", {
            src: `https://www.youtube-nocookie.com/embed/${vid}?rel=0`,
            title: str(node.props.title, "Video"),
            allow: "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture",
            allowfullscreen: true,
            loading: "lazy",
            style: "position:absolute;inset:0;width:100%;height:100%;border:0;",
          }),
        ]),
      );
    } else {
      children.push(h("div", { style: `display:flex;align-items:center;justify-content:center;aspect-ratio:16/9;border-radius:18px;background:${TOKENS.surface2};color:${TOKENS.faint};font-size:13px;font-weight:600;` }, ["Add a YouTube URL to embed a video"]));
    }
    if (str(node.props.title)) children.push(h("span", { style: `font-size:13.5px;font-weight:600;color:${TOKENS.muted};` }, [str(node.props.title)]));
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Gallery grid
// ---------------------------------------------------------------------------
const galleryGridDef: ComponentDef = {
  type: "gallery-grid",
  label: "Gallery Grid",
  category: "media",
  icon: "Images",
  description: "Responsive image grid with captions",
  keywords: ["gallery", "grid", "photos", "images", "portfolio"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "items", label: "Images (caption / URL)", kind: "items", columns: ["Caption", "Image URL"] },
    { key: "columns", label: "Columns (2–4)", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "gallery-grid",
    props: {
      title: "Recent work",
      columns: 3,
      items: [
        { a: "Aurora identity", b: "https://images.unsplash.com/photo-1557683316-973673baf926?w=600&q=80" },
        { a: "Nimbus app", b: "https://images.unsplash.com/photo-1551650975-87deedd944c3?w=600&q=80" },
        { a: "Pulse dashboard", b: "https://images.unsplash.com/photo-1460925895917-afdab827c52f?w=600&q=80" },
        { a: "Orbit site", b: "https://images.unsplash.com/photo-1517180102446-f3ece451e9d8?w=600&q=80" },
        { a: "Echo brand", b: "https://images.unsplash.com/photo-1523726491678-bf832e51443c?w=600&q=80" },
        { a: "Flux motion", b: "https://images.unsplash.com/photo-1550745165-9bc0b252726f?w=600&q=80" },
      ],
    },
    styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "24px", width: "100%", padding: "24px 0" } } },
  }),
  render: (node) => {
    const items = readItems(node.props.items).slice(0, 12);
    const cols = Math.min(4, Math.max(2, Math.round(num(node.props.columns, 3))));
    const children: VNode["children"] = [];
    if (str(node.props.title)) children.push(h("h2", { style: "font-size:clamp(22px,3vw,30px);font-weight:800;letter-spacing:-0.02em;margin:0;" }, [str(node.props.title)]));
    children.push(
      h(
        "div",
        { style: `display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:14px;` },
        items.map((it) => {
          const src = sanitizeMediaSrc(it.b);
          return h("figure", { style: "margin:0;border-radius:14px;overflow:hidden;position:relative;background:#eef0f6;" }, [
            src
              ? h("img", { src, alt: it.a, loading: "lazy", style: "width:100%;aspect-ratio:4/3;object-fit:cover;display:block;" })
              : h("div", { style: "width:100%;aspect-ratio:4/3;" }),
            ...(it.a
              ? [h("figcaption", { style: "position:absolute;inset-inline:0;bottom:0;padding:22px 12px 10px;background:linear-gradient(transparent,rgba(11,16,32,0.75));color:#fff;font-size:12.5px;font-weight:600;" }, [it.a])]
              : []),
          ]);
        }),
      ),
    );
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Captioned image (figure)
// ---------------------------------------------------------------------------
const captionedImageDef: ComponentDef = {
  type: "captioned-image",
  label: "Captioned Image",
  category: "media",
  icon: "Image",
  description: "Figure with caption & credit",
  keywords: ["figure", "caption", "credit", "image", "photo"],
  container: false,
  fields: [
    { key: "src", label: "Image", kind: "media" },
    { key: "alt", label: "Alt text", kind: "text" },
    { key: "caption", label: "Caption", kind: "text" },
    { key: "credit", label: "Credit", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "captioned-image",
    props: {
      src: "https://images.unsplash.com/photo-1506905925346-21bda4d32df4?w=1000&q=80",
      alt: "Mountain landscape at sunrise",
      caption: "Sunrise over the ridge — shot on the winter offsite.",
      credit: "Photo · Unsplash",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "10px",
          margin: "0",
          width: "100%",
          "max-width": "720px",
        },
      },
    },
  }),
  render: (node) => {
    const src = sanitizeMediaSrc(node.props.src);
    return h("figure", baseAttrs(node), [
      src
        ? h("img", { src, alt: str(node.props.alt, ""), loading: "lazy", style: `width:100%;border-radius:16px;display:block;aspect-ratio:16/9;object-fit:cover;background:${TOKENS.surface2};` })
        : h("div", { style: `width:100%;aspect-ratio:16/9;border-radius:16px;background:${TOKENS.surface2};` }),
      ...(str(node.props.caption)
        ? [
            h("figcaption", { style: `display:flex;justify-content:space-between;gap:12px;font-size:13px;color:${TOKENS.muted};line-height:1.5;` }, [
              h("span", {}, [str(node.props.caption)]),
              ...(str(node.props.credit) ? [h("span", { style: `color:${TOKENS.faint};white-space:nowrap;` }, [str(node.props.credit)])] : []),
            ]),
          ]
        : []),
    ]);
  },
};

export const MEDIA_DEFS: ComponentDef[] = [imageCompareDef, videoEmbedDef, galleryGridDef, captionedImageDef];
