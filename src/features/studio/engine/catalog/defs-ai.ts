// Harnex Studio catalog — AI & chat interface component definitions.
//
// Pattern inspiration only: shadcn/ui message & bubble primitives, Flowbite
// chat-bubble, daisyUI chat, react-bits PromptBar, MagicUI typing-animation.
//
// Convention: root visuals live in `defaults().styles`; prop-driven variants
// use runtime `hs-*` classes (see componentRuntimeCss in render.ts).

import type { ComponentDef } from "../registry";
import { sanitizeMediaSrc } from "../sanitize";
import { h, type VNode } from "../vnode";
import { baseAttrs, canvasTab, iconSvg, LEAF_FIELDS_ID, str, TOKENS } from "./helpers";

// ---------------------------------------------------------------------------
// Message bubble
// ---------------------------------------------------------------------------
const messageBubbleDef: ComponentDef = {
  type: "message-bubble",
  label: "Message Bubble",
  category: "ai",
  icon: "MessageSquareText",
  description: "Chat message (user / AI / system)",
  keywords: ["chat", "message", "bubble", "conversation"],
  container: false,
  textProp: "text",
  fields: [
    {
      key: "role",
      label: "Role",
      kind: "select",
      options: [
        { value: "user", label: "User" },
        { value: "assistant", label: "AI Assistant" },
        { value: "system", label: "System" },
      ],
    },
    { key: "author", label: "Author name", kind: "text" },
    { key: "text", label: "Message", kind: "textarea" },
    { key: "time", label: "Timestamp", kind: "text", placeholder: "12:04" },
    { key: "avatar", label: "Show avatar", kind: "boolean" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "message-bubble",
    props: {
      role: "assistant",
      author: "Harnex AI",
      text: "Sure! I've drafted a landing page using the Hero, Features and Pricing blocks. Want me to tune the colors?",
      time: "12:04",
      avatar: true,
    },
    styles: { base: { default: { display: "flex", gap: "10px", width: "100%", "justify-content": "flex-start" } } },
  }),
  render: (node) => {
    const role = str(node.props.role, "assistant");
    const text = str(node.props.text, "Message");
    const author = str(node.props.author);
    const time = str(node.props.time);
    const showAvatar = !!node.props.avatar;

    if (role === "system") {
      return h("div", { ...baseAttrs(node), class: "hs-msg hs-msg-system" }, [h("span", {}, [text])]);
    }
    const isUser = role === "user";
    const bubble = h("div", { class: isUser ? "hs-msg-bubble hs-msg-bubble-user" : "hs-msg-bubble" }, [text]);
    const meta =
      author || time
        ? h("div", { class: "hs-msg-meta" }, [
            ...(author ? [h("strong", {}, [author])] : []),
            ...(time ? [h("span", {}, [time])] : []),
          ])
        : null;
    const avatar = showAvatar
      ? h("span", { class: isUser ? "hs-msg-avatar hs-msg-avatar-user" : "hs-msg-avatar" }, [iconSvg(isUser ? "user" : "bot", 16)])
      : null;
    const children: VNode["children"] = [
      ...(isUser ? [] : avatar ? [avatar] : []),
      h("div", { class: isUser ? "hs-msg-col hs-msg-col-user" : "hs-msg-col" }, meta ? [meta, bubble] : [bubble]),
      ...(isUser && avatar ? [avatar] : []),
    ];
    return h("div", { ...baseAttrs(node), class: `hs-msg hs-msg-${isUser ? "user" : "assistant"}` }, children);
  },
};

// ---------------------------------------------------------------------------
// Prompt input (AI composer)
// ---------------------------------------------------------------------------
const promptInputDef: ComponentDef = {
  type: "prompt-input",
  label: "Prompt Input",
  category: "ai",
  icon: "TextCursorInput",
  description: "AI composer with model & actions",
  keywords: ["prompt", "composer", "input", "chat", "ai"],
  container: false,
  fields: [
    { key: "placeholder", label: "Placeholder", kind: "text" },
    { key: "sendLabel", label: "Send button label", kind: "text" },
    { key: "model", label: "Model name", kind: "text", placeholder: "e.g. GPT-5" },
    { key: "showAttach", label: "Show attach button", kind: "boolean" },
    { key: "showMic", label: "Show microphone", kind: "boolean" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "prompt-input",
    props: { placeholder: "Ask anything…", sendLabel: "Send", model: "Harnex Pro", showAttach: true, showMic: true },
    styles: { base: { default: { width: "100%", "max-width": "640px" } } },
  }),
  render: (node, ctx) => {
    const iconBtn = (glyph: string, label: string) =>
      h("button", { type: "button", ...canvasTab(ctx.mode), class: "hs-prompt-icon", "aria-label": label, title: label }, [iconSvg(glyph, 15)]);
    return h(
      "div",
      { ...baseAttrs(node), class: "hs-prompt" },
      [
        h("textarea", {
          ...canvasTab("canvas"),
          rows: "2",
          placeholder: str(node.props.placeholder, "Ask anything…"),
          class: "hs-prompt-input",
        }),
        h("div", { style: "display:flex;align-items:center;gap:8px;" }, [
          ...(str(node.props.model) ? [h("span", { class: "hs-prompt-model" }, [iconSvg("cpu", 13), str(node.props.model)])] : []),
          h("span", { style: "flex:1;" }),
          ...(node.props.showAttach ? [iconBtn("paperclip", "Attach file")] : []),
          ...(node.props.showMic ? [iconBtn("mic", "Voice input")] : []),
          h("button", { type: "button", ...canvasTab(ctx.mode), class: "hs-prompt-send" }, [iconSvg("send", 14), str(node.props.sendLabel, "Send")]),
        ]),
      ],
    );
  },
};

// ---------------------------------------------------------------------------
// Thinking indicator
// ---------------------------------------------------------------------------
const thinkingDotsDef: ComponentDef = {
  type: "thinking-dots",
  label: "Thinking Indicator",
  category: "ai",
  icon: "Loader",
  description: "Animated 'AI is typing' dots",
  keywords: ["typing", "thinking", "loading", "ai", "dots"],
  container: false,
  fields: [
    { key: "label", label: "Label", kind: "text" },
    { key: "tone", label: "Tone", kind: "select", options: [{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "thinking-dots",
    props: { label: "Harnex AI is thinking", tone: "light" },
    styles: { base: { default: { display: "inline-flex", width: "fit-content" } } },
  }),
  render: (node) => {
    const dark = str(node.props.tone) === "dark";
    const cls = `hs-thinking${dark ? " hs-thinking-dark" : ""}`;
    const dot = (i: number) => h("span", { class: "hs-thinking-dot", style: `animation-delay:${i * 160}ms;` });
    return h("div", { ...baseAttrs(node), role: "status", "aria-live": "polite", class: cls }, [
      h("span", { style: "display:inline-flex;gap:4px;align-items:center;" }, [dot(0), dot(1), dot(2)]),
      ...(str(node.props.label) ? [h("span", { class: "hs-thinking-label" }, [str(node.props.label)])] : []),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Tool indicator
// ---------------------------------------------------------------------------
const TOOL_STATUSES = ["running", "done", "error"] as const;

const toolIndicatorDef: ComponentDef = {
  type: "tool-indicator",
  label: "Tool Indicator",
  category: "ai",
  icon: "Wrench",
  description: "Agent tool call status pill",
  keywords: ["tool", "agent", "function call", "status", "ai"],
  container: false,
  fields: [
    { key: "label", label: "Tool name", kind: "text" },
    { key: "meta", label: "Detail", kind: "text", placeholder: "e.g. searched 12 results" },
    { key: "status", label: "Status", kind: "select", options: TOOL_STATUSES.map((v) => ({ value: v, label: v[0]!.toUpperCase() + v.slice(1) })) },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "tool-indicator",
    props: { label: "Web search", meta: "Fetched 8 sources", status: "done" },
    styles: { base: { default: { display: "inline-flex", width: "fit-content" } } },
  }),
  render: (node) => {
    const status = str(node.props.status, "running");
    const safe = TOOL_STATUSES.includes(status as (typeof TOOL_STATUSES)[number]) ? status : "running";
    const glyph = safe === "done" ? "circle-check" : safe === "error" ? "x-circle" : "loader";
    return h(
      "div",
      { ...baseAttrs(node), class: `hs-tool hs-tool-${safe}` },
      [
        h("span", { class: safe === "running" ? "hs-tool-ico hs-spin" : "hs-tool-ico" }, [iconSvg(glyph, 15)]),
        h("span", { style: "display:inline-flex;flex-direction:column;" }, [
          h("span", { style: "font-size:12.5px;font-weight:700;" }, [str(node.props.label, "Tool")]),
          ...(str(node.props.meta) ? [h("span", { style: "font-size:11.5px;opacity:0.75;" }, [str(node.props.meta)])] : []),
        ]),
      ],
    );
  },
};

export const AI_DEFS: ComponentDef[] = [messageBubbleDef, promptInputDef, thinkingDotsDef, toolIndicatorDef];
