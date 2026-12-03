// Harnex Studio catalog — card component definitions.
//
// Pattern inspiration only: shadcn/ui Card, MUI Card family, daisyUI stat/card,
// MagicUI neon-gradient-card & bento, react-bits ProfileCard/SpotlightCard.
// All implementations are original native VNode renderers.
//
// Convention: card chrome lives in `defaults().styles`; prop-driven accents
// use runtime `hs-*` classes (see componentRuntimeCss in render.ts).

import type { ComponentDef } from "../registry";
import { sanitizeHref, sanitizeMediaSrc } from "../sanitize";
import { h, type VNode } from "../vnode";
import { baseAttrs, canvasTab, iconSvg, LEAF_FIELDS_ID, num, readItems, str, TOKENS } from "./helpers";

const CARD_STYLE: Record<string, string> = {
  display: "flex",
  "flex-direction": "column",
  gap: "14px",
  padding: "26px",
  "border-radius": "20px",
  "background-color": TOKENS.surface1,
  border: `1px solid ${TOKENS.border}`,
  "box-shadow": TOKENS.shadow,
  width: "100%",
};

const cardStyle = (extra: Record<string, string> = {}): Record<string, string> => ({ ...CARD_STYLE, ...extra });

// ---------------------------------------------------------------------------
// Feature card
// ---------------------------------------------------------------------------
const featureCardDef: ComponentDef = {
  type: "feature-card",
  label: "Feature Card",
  category: "cards",
  icon: "Sparkles",
  description: "Icon + title + copy feature block",
  keywords: ["feature", "benefit", "icon card"],
  container: false,
  fields: [
    { key: "icon", label: "Icon", kind: "icon" },
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Description", kind: "textarea" },
    { key: "linkLabel", label: "Link label", kind: "text", placeholder: "Learn more" },
    { key: "linkHref", label: "Link URL", kind: "url" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "feature-card",
    props: {
      icon: "zap",
      title: "Lightning fast",
      text: "Ship interfaces in minutes with a catalog built for speed — no boilerplate, no context switching.",
      linkLabel: "Learn more",
      linkHref: "#",
    },
    styles: { base: { default: cardStyle({ "max-width": "360px" }) } },
  }),
  render: (node) => {
    const link = sanitizeHref(node.props.linkHref);
    const linkLabel = str(node.props.linkLabel);
    const children: VNode["children"] = [
      h("span", { style: `display:inline-flex;align-items:center;justify-content:center;width:46px;height:46px;border-radius:13px;background:${TOKENS.primarySoft};color:${TOKENS.primary};flex:none;` }, [iconSvg(str(node.props.icon, "zap"), 22)]),
      h("h3", { style: "font-size:17px;font-weight:700;letter-spacing:-0.01em;margin:0;" }, [str(node.props.title, "Feature title")]),
      h("p", { style: `font-size:14px;line-height:1.6;color:${TOKENS.muted};margin:0;` }, [str(node.props.text, "Feature description.")]),
    ];
    if (linkLabel) {
      children.push(h("a", { href: link, style: `display:inline-flex;align-items:center;gap:5px;font-size:13.5px;font-weight:600;color:${TOKENS.primary};text-decoration:none;margin-top:2px;` }, [linkLabel, iconSvg("arrow-right", 14)]));
    }
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Pricing card
// ---------------------------------------------------------------------------
const pricingCardDef: ComponentDef = {
  type: "pricing-card",
  label: "Pricing Card",
  category: "cards",
  icon: "BadgeDollarSign",
  description: "Plan card with price & feature list",
  keywords: ["pricing", "plan", "tier", "subscription"],
  container: false,
  fields: [
    { key: "plan", label: "Plan name", kind: "text" },
    { key: "price", label: "Price", kind: "text", placeholder: "$24" },
    { key: "period", label: "Period", kind: "text", placeholder: "/month" },
    { key: "description", label: "Description", kind: "text" },
    { key: "features", label: "Features", kind: "items", columns: ["Feature", "Included (yes/no)"] },
    { key: "cta", label: "Button label", kind: "text" },
    { key: "badge", label: "Highlight badge", kind: "text", placeholder: "Most popular" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "pricing-card",
    props: {
      plan: "Pro",
      price: "$24",
      period: "/month",
      description: "For growing teams that need more power.",
      features: [
        { a: "Unlimited projects", b: "yes" },
        { a: "160+ native components", b: "yes" },
        { a: "Priority support", b: "yes" },
        { a: "Custom domains", b: "no" },
      ],
      cta: "Start free trial",
      badge: "Most popular",
    },
    styles: { base: { default: cardStyle({ "max-width": "360px" }) } },
  }),
  render: (node, ctx) => {
    const badge = str(node.props.badge);
    const highlighted = !!badge;
    const features = readItems(node.props.features).slice(0, 10);
    const children: VNode["children"] = [];
    if (highlighted) {
      children.push(h("span", { style: `align-self:flex-start;padding:4px 11px;border-radius:9999px;background:${TOKENS.primary};color:#fff;font-size:11.5px;font-weight:700;letter-spacing:0.02em;` }, [badge]));
    }
    children.push(
      h("div", {}, [
        h("h3", { style: "font-size:16px;font-weight:700;margin:0 0 6px;" }, [str(node.props.plan, "Plan")]),
        h("div", { style: "display:flex;align-items:baseline;gap:4px;" }, [
          h("span", { style: "font-size:40px;font-weight:800;letter-spacing:-0.03em;line-height:1;" }, [str(node.props.price, "$0")]),
          h("span", { style: `font-size:14px;color:${TOKENS.muted};font-weight:500;` }, [str(node.props.period, "/mo")]),
        ]),
        ...(str(node.props.description) ? [h("p", { style: `font-size:13.5px;color:${TOKENS.muted};margin:10px 0 0;line-height:1.5;` }, [str(node.props.description)])] : []),
      ]),
    );
    if (features.length) {
      children.push(
        h(
          "ul",
          { style: "list-style:none;margin:2px 0 0;padding:0;display:flex;flex-direction:column;gap:9px;" },
          features.map((f) => {
            const included = f.b.trim().toLowerCase() !== "no";
            return h("li", { style: `display:flex;align-items:center;gap:9px;font-size:13.5px;color:${included ? TOKENS.foregroundSoft : TOKENS.faint};` }, [
              h("span", { style: `display:inline-flex;flex:none;color:${included ? TOKENS.success : TOKENS.faint};` }, [iconSvg(included ? "check" : "x", 15)]),
              h("span", included ? {} : { style: "text-decoration:line-through;" }, [f.a]),
            ]);
          }),
        ),
      );
    }
    children.push(
      h(
        "button",
        {
          type: "button",
          ...canvasTab(ctx.mode),
          style: `margin-top:6px;padding:12px 18px;border-radius:12px;border:${highlighted ? "0" : `1px solid ${TOKENS.border}`};background:${highlighted ? TOKENS.primary : "transparent"};color:${highlighted ? "#fff" : TOKENS.foreground};font-size:14px;font-weight:600;cursor:pointer;box-shadow:${highlighted ? "0 8px 20px rgba(90,69,242,0.3)" : "none"};`,
        },
        [str(node.props.cta, "Choose plan")],
      ),
    );
    return h("div", { ...baseAttrs(node), class: highlighted ? "hs-pricing is-highlighted" : "hs-pricing" }, children);
  },
};

// ---------------------------------------------------------------------------
// Product card
// ---------------------------------------------------------------------------
const productCardDef: ComponentDef = {
  type: "product-card",
  label: "Product Card",
  category: "cards",
  icon: "ShoppingBag",
  description: "Image, title, rating & price card",
  keywords: ["product", "shop", "commerce", "ecommerce"],
  container: false,
  fields: [
    { key: "image", label: "Image", kind: "media" },
    { key: "category", label: "Category", kind: "text" },
    { key: "title", label: "Title", kind: "text" },
    { key: "price", label: "Price", kind: "text" },
    { key: "oldPrice", label: "Compare-at price", kind: "text", placeholder: "optional" },
    { key: "rating", label: "Rating (0–5)", kind: "number" },
    { key: "cta", label: "Button label", kind: "text" },
    { key: "badge", label: "Badge", kind: "text", placeholder: "Sale / New" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "product-card",
    props: {
      image: "https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=700&q=80",
      category: "Accessories",
      title: "Aurora Desk Lamp",
      price: "$89",
      oldPrice: "$129",
      rating: 4.5,
      cta: "Add to cart",
      badge: "Sale",
    },
    styles: { base: { default: cardStyle({ padding: "14px", "max-width": "320px" }) } },
  }),
  render: (node, ctx) => {
    const src = sanitizeMediaSrc(node.props.image);
    const rating = Math.min(5, Math.max(0, num(node.props.rating, 5)));
    const rounded = Math.round(rating);
    const stars = "★★★★★".slice(0, rounded) + "☆☆☆☆☆".slice(0, 5 - rounded);
    const badge = str(node.props.badge);
    const children: VNode["children"] = [];
    if (src) {
      children.push(
        h("div", { style: "position:relative;border-radius:14px;overflow:hidden;aspect-ratio:4/3;background:#eef0f6;" }, [
          h("img", { src, alt: str(node.props.title, "Product"), loading: "lazy", style: "width:100%;height:100%;object-fit:cover;display:block;" }),
          ...(badge ? [h("span", { style: `position:absolute;top:10px;inset-inline-start:10px;padding:4px 10px;border-radius:9999px;background:${TOKENS.primary};color:#fff;font-size:11px;font-weight:700;` }, [badge])] : []),
        ]),
      );
    }
    children.push(
      h("div", { style: "display:flex;flex-direction:column;gap:6px;padding:2px;" }, [
        ...(str(node.props.category) ? [h("span", { style: `font-size:11.5px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:${TOKENS.primary};` }, [str(node.props.category)])] : []),
        h("h3", { style: "font-size:16px;font-weight:700;margin:0;" }, [str(node.props.title, "Product")]),
        h("span", { style: "font-size:12.5px;color:#f59e0b;letter-spacing:1px;", "aria-label": `${rating} out of 5` }, [stars]),
        h("div", { style: "display:flex;align-items:baseline;gap:8px;margin-top:2px;" }, [
          h("span", { style: "font-size:19px;font-weight:800;" }, [str(node.props.price, "$0")]),
          ...(str(node.props.oldPrice) ? [h("span", { style: `font-size:13.5px;color:${TOKENS.faint};text-decoration:line-through;` }, [str(node.props.oldPrice)])] : []),
        ]),
      ]),
    );
    children.push(
      h(
        "button",
        {
          type: "button",
          ...canvasTab(ctx.mode),
          style: `display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:11px 16px;border-radius:12px;border:0;background:${TOKENS.foreground};color:#fff;font-size:13.5px;font-weight:600;cursor:pointer;`,
        },
        [iconSvg("shopping-cart", 15), str(node.props.cta, "Add to cart")],
      ),
    );
    return h("div", { ...baseAttrs(node), class: "hs-product-card" }, children);
  },
};

// ---------------------------------------------------------------------------
// Profile card
// ---------------------------------------------------------------------------
const profileCardDef: ComponentDef = {
  type: "profile-card",
  label: "Profile Card",
  category: "cards",
  icon: "UserCircle",
  description: "Avatar, name, role & social links",
  keywords: ["profile", "team", "person", "author", "user"],
  container: false,
  fields: [
    { key: "image", label: "Photo", kind: "media" },
    { key: "name", label: "Name", kind: "text" },
    { key: "role", label: "Role", kind: "text" },
    { key: "bio", label: "Bio", kind: "textarea" },
    { key: "socials", label: "Links", kind: "items", columns: ["Label", "URL"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "profile-card",
    props: {
      image: "https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=400&q=80",
      name: "Aria Chen",
      role: "Design Lead",
      bio: "Building delightful interfaces for a decade. Coffee, type & motion.",
      socials: [
        { a: "Website", b: "#" },
        { a: "Email", b: "mailto:aria@example.com" },
      ],
    },
    styles: { base: { default: cardStyle({ "align-items": "center", "text-align": "center", padding: "30px 26px", "max-width": "320px" }) } },
  }),
  render: (node) => {
    const src = sanitizeMediaSrc(node.props.image);
    const socials = readItems(node.props.socials).slice(0, 6);
    const children: VNode["children"] = [];
    children.push(
      src
        ? h("img", { src, alt: str(node.props.name, "Profile"), loading: "lazy", style: `width:88px;height:88px;border-radius:9999px;object-fit:cover;border:3px solid ${TOKENS.surface1};box-shadow:0 8px 22px rgba(20,28,60,0.18);align-self:center;` })
        : h("span", { style: "display:inline-flex;align-items:center;justify-content:center;width:88px;height:88px;border-radius:9999px;background:linear-gradient(135deg,#5a45f2,#0e9bab);color:#fff;align-self:center;" }, [iconSvg("user", 38)]),
    );
    children.push(
      h("div", { style: "display:flex;flex-direction:column;gap:3px;align-items:center;" }, [
        h("h3", { style: "font-size:17px;font-weight:700;margin:0;" }, [str(node.props.name, "Name")]),
        h("span", { style: `font-size:13px;font-weight:600;color:${TOKENS.primary};` }, [str(node.props.role, "Role")]),
      ]),
    );
    if (str(node.props.bio)) children.push(h("p", { style: `font-size:13.5px;line-height:1.55;color:${TOKENS.muted};margin:0;` }, [str(node.props.bio)]));
    if (socials.length) {
      children.push(
        h(
          "div",
          { style: "display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:2px;" },
          socials.map((s) => h("a", { href: sanitizeHref(s.b), style: `padding:6px 13px;border-radius:9999px;border:1px solid ${TOKENS.border};font-size:12px;font-weight:600;color:${TOKENS.foregroundSoft};text-decoration:none;background:${TOKENS.surface2};` }, [s.a])),
        ),
      );
    }
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Testimonial card
// ---------------------------------------------------------------------------
const testimonialCardDef: ComponentDef = {
  type: "testimonial-card",
  label: "Testimonial Card",
  category: "cards",
  icon: "Quote",
  description: "Quote, author & rating card",
  keywords: ["testimonial", "quote", "review", "social proof"],
  container: false,
  fields: [
    { key: "quote", label: "Quote", kind: "textarea" },
    { key: "name", label: "Author", kind: "text" },
    { key: "role", label: "Role / company", kind: "text" },
    { key: "image", label: "Avatar", kind: "media" },
    { key: "rating", label: "Rating (0–5, 0 = none)", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "testimonial-card",
    props: {
      quote: "Harnex Studio replaced three tools for us. The component catalog is the fastest way we've ever shipped a landing page.",
      name: "Mehul Shah",
      role: "Head of Product, Northwind",
      image: "https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=200&q=80",
      rating: 5,
    },
    styles: { base: { default: cardStyle({ "max-width": "380px" }) } },
  }),
  render: (node) => {
    const src = sanitizeMediaSrc(node.props.image);
    const rating = num(node.props.rating, 0);
    const children: VNode["children"] = [h("span", { style: `color:${TOKENS.primary};opacity:0.85;flex:none;` }, [iconSvg("quote", 26)])];
    if (rating > 0) {
      const rounded = Math.min(5, Math.max(0, Math.round(rating)));
      children.push(h("span", { style: "font-size:13px;color:#f59e0b;letter-spacing:1.5px;", "aria-label": `${rounded} out of 5 stars` }, ["★★★★★".slice(0, rounded) + "☆☆☆☆☆".slice(0, 5 - rounded)]));
    }
    children.push(h("blockquote", { style: "font-size:15px;line-height:1.65;margin:0;font-style:normal;" }, [`“${str(node.props.quote, "Quote text")}”`]));
    children.push(
      h("div", { style: "display:flex;align-items:center;gap:11px;margin-top:4px;" }, [
        src
          ? h("img", { src, alt: str(node.props.name, "Author"), loading: "lazy", style: "width:40px;height:40px;border-radius:9999px;object-fit:cover;flex:none;" })
          : h("span", { style: `display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:9999px;background:${TOKENS.primarySoft};color:${TOKENS.primary};flex:none;` }, [iconSvg("user", 19)]),
        h("div", { style: "display:flex;flex-direction:column;" }, [
          h("strong", { style: "font-size:13.5px;" }, [str(node.props.name, "Author")]),
          ...(str(node.props.role) ? [h("span", { style: `font-size:12.5px;color:${TOKENS.muted};` }, [str(node.props.role)])] : []),
        ]),
      ]),
    );
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Notification card (toast-style)
// ---------------------------------------------------------------------------
const TOAST_VARIANTS = ["info", "success", "warning", "danger"] as const;

const notificationCardDef: ComponentDef = {
  type: "notification-card",
  label: "Notification Card",
  category: "cards",
  icon: "Bell",
  description: "Toast-style status notification",
  keywords: ["toast", "notification", "alert", "snackbar"],
  container: false,
  fields: [
    { key: "variant", label: "Variant", kind: "select", options: TOAST_VARIANTS.map((v) => ({ value: v, label: v[0]!.toUpperCase() + v.slice(1) })) },
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Message", kind: "textarea" },
    { key: "action", label: "Action label", kind: "text", placeholder: "Undo" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "notification-card",
    props: { variant: "success", title: "Changes published", text: "Your site is live at aurora.studio.", action: "Undo" },
    styles: { base: { default: { width: "100%", "max-width": "380px" } } },
  }),
  render: (node, ctx) => {
    const variant = str(node.props.variant, "info");
    const cls = `hs-toast hs-toast-${TOAST_VARIANTS.includes(variant as (typeof TOAST_VARIANTS)[number]) ? variant : "info"}`;
    const children: VNode["children"] = [
      h("span", { class: "hs-toast-ico" }, [iconSvg(variant === "success" ? "circle-check" : variant === "warning" ? "alert-triangle" : variant === "danger" ? "x-circle" : "info", 19)]),
      h("div", { style: "display:flex;flex-direction:column;gap:2px;flex:1;min-width:0;" }, [
        h("strong", { style: "font-size:13.5px;" }, [str(node.props.title, "Notification")]),
        ...(str(node.props.text) ? [h("p", { style: "font-size:13px;line-height:1.5;opacity:0.85;margin:0;" }, [str(node.props.text)])] : []),
      ]),
      ...(str(node.props.action) ? [h("button", { type: "button", ...canvasTab(ctx.mode), class: "hs-toast-action" }, [str(node.props.action)])] : []),
      h("span", { class: "hs-toast-close", "aria-hidden": "true" }, [iconSvg("x", 14)]),
    ];
    return h("div", { ...baseAttrs(node), role: "status", class: cls }, children);
  },
};

// ---------------------------------------------------------------------------
// Glass card
// ---------------------------------------------------------------------------
const GLASS_TINTS = ["light", "dark", "primary"] as const;

const glassCardDef: ComponentDef = {
  type: "glass-card",
  label: "Glass Card",
  category: "cards",
  icon: "Box",
  description: "Frosted glassmorphism panel",
  keywords: ["glass", "glassmorphism", "frosted", "blur"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Description", kind: "textarea" },
    { key: "blur", label: "Blur (px)", kind: "number" },
    { key: "tint", label: "Tint", kind: "select", options: GLASS_TINTS.map((v) => ({ value: v, label: v[0]!.toUpperCase() + v.slice(1) })) },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "glass-card",
    props: {
      title: "Liquid glass",
      text: "Frosted panels that adapt to any backdrop — perfect over gradients and imagery.",
      blur: 16,
      tint: "light",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "10px",
          padding: "26px",
          "border-radius": "22px",
          "background-image": "linear-gradient(135deg, #5a45f2 0%, #0e9bab 55%, #f59e0b 130%)",
          width: "100%",
          "max-width": "360px",
        },
      },
    },
  }),
  render: (node) => {
    const blur = Math.min(40, Math.max(0, num(node.props.blur, 16)));
    const tint = str(node.props.tint, "light");
    const cls = `hs-glass hs-glass-${GLASS_TINTS.includes(tint as (typeof GLASS_TINTS)[number]) ? tint : "light"}`;
    return h(
      "div",
      { ...baseAttrs(node), class: cls, style: `backdrop-filter:blur(${blur}px) saturate(160%);-webkit-backdrop-filter:blur(${blur}px) saturate(160%);` },
      [
        h("h3", { style: "font-size:18px;font-weight:700;letter-spacing:-0.01em;margin:0;" }, [str(node.props.title, "Glass card")]),
        h("p", { style: "font-size:14px;line-height:1.6;opacity:0.85;margin:0;" }, [str(node.props.text, "Glass description.")]),
      ],
    );
  },
};

export const CARD_DEFS: ComponentDef[] = [featureCardDef, pricingCardDef, productCardDef, profileCardDef, testimonialCardDef, notificationCardDef, glassCardDef];
