/**
 * Phase 4: Universal In-Browser Live Preview Compiler (`previewHtml.ts`).
 *
 * Supports:
 * 1. Full React 18 + JSX / TSX / TypeScript in-browser transpilation via
 *    `@babel/standalone` (`typescript` + `react` + `commonjs` presets),
 *    Tailwind CSS CDN, Vazirmatn/Inter typography, universal `lucide-react`
 *    & `framer-motion` runtime shims, and multi-file virtual module resolution.
 * 2. Plain HTML / CSS / JS & HTML5 Canvas Games with inline virtual assets.
 * 3. `#error-boundary` overlay with one-click `TRIGGER_AI_FIX` postMessage
 *    bridge back to the parent chat composer for automatic AI self-healing.
 * 4. `PREVIEW_READY` postMessage signal for the 10-second Watchdog Timer.
 */

import { PREVIEW_STUDIO_BRIDGE_SCRIPT } from "@/features/preview/previewBridge";
import type { VirtualFile } from "@/lib/types";

const CONSOLE_SNIPPET = `<script>
(function(){
  var send=function(type,args){try{parent.postMessage({__apiset:true,type:type,args:args},"*")}catch(e){}};
  var notifyReady=function(){try{parent.postMessage({__ohPreview:true,type:"PREVIEW_READY"},"*")}catch(e){}};
  window.__ohNotifyPreviewReady=notifyReady;
  ["log","warn","error","info","debug"].forEach(function(m){
    var original=console[m];
    console[m]=function(){var args=Array.prototype.slice.call(arguments).map(function(a){try{return typeof a==="string"?a:JSON.stringify(a)}catch(e){return String(a)}});send(m,args);if(original)original.apply(console,arguments)};
  });
  window.addEventListener("error",function(e){
    send("error",[e.message+" ("+(e.filename||"preview")+":"+(e.lineno||0)+")"]);
    if(typeof window.__ohShowErrorBoundary==="function"&&e.message){
      window.__ohShowErrorBoundary(e.error&&e.error.stack?e.error.stack:e.message);
    }
  });
  window.addEventListener("unhandledrejection",function(e){
    var msg="Unhandled rejection: "+String(e.reason&&e.reason.message?e.reason.message:e.reason);
    send("error",[msg]);
  });
  var hasRenderedDom=function(){
    var b=document.body;
    if(!b||!b.children)return false;
    for(var i=0;i<b.children.length;i++){
      if(b.children[i].id!=="error-boundary")return true;
    }
    return false;
  };
  window.addEventListener("DOMContentLoaded",function(){notifyReady()});
  window.addEventListener("load",function(){notifyReady()});
  document.addEventListener("readystatechange",function(){
    if(document.readyState==="interactive"||document.readyState==="complete")notifyReady();
  });
  if(document.readyState==="interactive"||document.readyState==="complete"){
    setTimeout(notifyReady,0);
  }
  [150,600,1500].forEach(function(ms){
    setTimeout(function(){
      if(document.readyState!=="loading"||hasRenderedDom())notifyReady();
    },ms);
  });
  window.addEventListener("message",function(ev){
    if(!ev||ev.source!==window.parent)return;
    if(ev&&ev.data&&ev.data.__ohPreviewPing===true&&(document.readyState!=="loading"||hasRenderedDom())){
      notifyReady();
    }
  });
  var postPager=function(msg){try{msg.__ohPager=true;parent.postMessage(msg,"*")}catch(e){}};
  var sx=0,sy=0,lx=0,lt=0,vx=0,st=0,mode="";
  function canScrollLeft(el){
    while(el&&el!==document.documentElement){
      var s=getComputedStyle(el);
      if((s.overflowX==="auto"||s.overflowX==="scroll")&&el.scrollWidth>el.clientWidth+2&&el.scrollLeft>2)return true;
      el=el.parentElement;
    }
    return (document.scrollingElement&&document.scrollingElement.scrollLeft>2);
  }
  function begin(m,x,y,t){
    if(window.__ohStudioMode&&window.__ohStudioMode!=="off")return;
    if(t&&t.closest&&t.closest("input,textarea,select,[contenteditable=true]"))return;
    mode=m;sx=lx=x;sy=y;lt=Date.now();vx=0;st=1;
  }
  function move(x,y,ev){
    if(!st)return;
    var dx=x-sx,dy=y-sy;
    if(st===1){
      if(Math.hypot(dx,dy)<6)return;
      if(Math.abs(dy)>Math.abs(dx)||dx<=0||canScrollLeft(ev.target)){st=0;return;}
      st=2;postPager({phase:"start"});
    }
    if(st===2){
      if(ev.cancelable)ev.preventDefault();
      var now=Date.now(),dt=Math.max(1,now-lt);
      vx=vx*0.4+((x-lx)/dt)*0.6;lx=x;lt=now;
      postPager({phase:"move",dx:dx});
    }
  }
  function finish(cancel){
    if(st===2)postPager({phase:"end",dx:lx-sx,vx:vx,cancel:!!cancel});
    st=0;mode="";
  }
  window.addEventListener("touchstart",function(e){if(e.touches.length===1){var t=e.touches[0];begin("t",t.clientX,t.clientY,e.target)}else if(st===2)finish(true)},{passive:true});
  window.addEventListener("touchmove",function(e){if(mode==="t"&&e.touches.length===1){var t=e.touches[0];move(t.clientX,t.clientY,e)}},{passive:false});
  window.addEventListener("touchend",function(){if(mode==="t")finish(false)},{passive:true});
  window.addEventListener("touchcancel",function(){if(mode==="t")finish(true)},{passive:true});
  window.addEventListener("mousedown",function(e){if(e.button===0)begin("m",e.clientX,e.clientY,e.target)});
  window.addEventListener("mousemove",function(e){if(mode==="m")move(e.clientX,e.clientY,e)});
  window.addEventListener("mouseup",function(){if(mode==="m")finish(false)});
})();
</script>`;

const ERROR_BOUNDARY_UI = `
<div id="error-boundary" style="display:none;position:fixed;inset:16px;z-index:2147483646;max-height:calc(100vh - 32px);overflow:auto;padding:20px;background:rgba(24,10,14,0.96);border:1px solid rgba(248,113,113,0.45);border-radius:16px;color:#fecaca;font-family:'Vazirmatn',Inter,system-ui,sans-serif;box-shadow:0 24px 60px rgba(0,0,0,0.55)">
  <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px;direction:rtl">
    <strong style="font-size:14px;color:#fca5a5">خطای زمان اجرا در پیش‌نمایش (Runtime / Transpile Error)</strong>
    <button id="oh-dismiss-err" type="button" style="background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.14);color:#fecaca;padding:4px 10px;border-radius:8px;cursor:pointer;font-size:12px">بستن</button>
  </div>
  <pre id="error-message" dir="ltr" style="margin:0;white-space:pre-wrap;word-break:break-word;font:12px/1.6 'JetBrains Mono',ui-monospace,monospace;background:rgba(0,0,0,0.45);padding:12px;border-radius:10px;color:#fee2e2;max-height:240px;overflow:auto"></pre>
  <div style="display:flex;justify-content:flex-end;margin-top:12px;direction:rtl">
    <button id="oh-ai-fix-btn" type="button" style="background:#ef4444;color:#fff;padding:8px 16px;border-radius:10px;border:none;cursor:pointer;font-family:inherit;font-size:13px;font-weight:600;box-shadow:0 8px 20px rgba(239,68,68,0.35)">
      ارسال خطا به هوش مصنوعی برای تعمیر خودکار
    </button>
  </div>
</div>
<script>
(function(){
  var box=document.getElementById("error-boundary");
  var pre=document.getElementById("error-message");
  var fixBtn=document.getElementById("oh-ai-fix-btn");
  var closeBtn=document.getElementById("oh-dismiss-err");
  window.__ohShowErrorBoundary=function(msg){
    if(!box||!pre)return;
    pre.textContent=String(msg||"Unknown preview error");
    box.style.display="block";
    if(typeof window.__ohNotifyPreviewReady==="function")window.__ohNotifyPreviewReady();
  };
  if(closeBtn){
    closeBtn.addEventListener("click",function(){if(box)box.style.display="none";});
  }
  if(fixBtn){
    fixBtn.addEventListener("click",function(){
      var errText=pre?pre.textContent:"";
      try{
        window.parent.postMessage({type:"TRIGGER_AI_FIX",error:errText},"*");
      }catch(e){}
    });
  }
})();
</script>`;

function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function inlineAssets(html: string, files: VirtualFile[]): string {
  const byPath = new Map(files.map((f) => [f.path.replace(/^\.?\//, ""), f]));
  const lookup = (href: string) => byPath.get(href.replace(/^\.?\//, ""));

  let output = html.replace(
    /<link\b[^>]*href=["']([^"']+)["'][^>]*>/gi,
    (tag, href: string) => {
      const file = lookup(href);
      if (file && file.language === "css") {
        return `<style>\n${file.content}\n</style>`;
      }
      // Make external Google Fonts stylesheets non-render-blocking so slow/filtered
      // font CDNs never stall Tailwind, inline scripts, or DOMContentLoaded.
      if (
        /fonts\.googleapis\.com/i.test(href) &&
        /rel=["']stylesheet["']/i.test(tag) &&
        !/\bonload=/i.test(tag) &&
        !/\bmedia=/i.test(tag)
      ) {
        return tag.replace(
          /\/?>$/,
          (end) => ` media="print" onload="this.media='all'"${end}`,
        );
      }
      return tag;
    },
  );

  output = output.replace(
    /<script\b([^>]*)\bsrc=["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
    (tag, attrs: string, src: string, restAttrs: string) => {
      const file = lookup(src);
      if (!file) return tag;
      const allAttrs = `${attrs || ""}${restAttrs || ""}`;
      const isJsxScript =
        /\.(jsx|tsx|ts)$/i.test(file.path) ||
        file.language === "jsx" ||
        file.language === "tsx" ||
        file.language === "typescript";
      if (isJsxScript && !/type=["']text\/babel["']/i.test(allAttrs)) {
        return `<script type="text/babel" data-presets="typescript,react"${allAttrs}>\n${file.content}\n</script>`;
      }
      return `<script${allAttrs}>${file.content}</script>`;
    },
  );

  const needsInlineBabel =
    /<script\b[^>]*type=["']text\/babel["']/i.test(output) &&
    !/babel(\.min)?\.js/i.test(output);
  const babelScriptTag = needsInlineBabel
    ? `<script src="https://unpkg.com/@babel/standalone/babel.min.js" crossorigin></script>`
    : "";

  const injectedHead = `${CONSOLE_SNIPPET}${PREVIEW_STUDIO_BRIDGE_SCRIPT}${babelScriptTag}`;
  if (/<head[^>]*>/i.test(output)) {
    output = output.replace(/<head([^>]*)>/i, `<head$1>${injectedHead}`);
  } else {
    output = `${injectedHead}${output}`;
  }

  if (/<\/body>/i.test(output)) {
    output = output.replace(/<\/body>/i, `${ERROR_BOUNDARY_UI}</body>`);
  } else {
    output = `${output}${ERROR_BOUNDARY_UI}`;
  }

  return output;
}

function isReactLikeFile(file: VirtualFile): boolean {
  const ext = file.path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "tsx" || ext === "jsx" || ext === "ts") return true;
  if (file.language === "tsx" || file.language === "jsx" || file.language === "typescript") {
    return true;
  }
  if (file.language === "javascript") {
    return (
      /\bfrom\s+["']react["']/.test(file.content) ||
      /\bexport\s+default\s+function\b/.test(file.content) ||
      /<[A-Z][A-Za-z0-9]*[\s/>]/.test(file.content) ||
      /return\s*\(?\s*<[a-z][\w-]*[\s/>]/i.test(file.content) ||
      /\bReact\.createElement\b/.test(file.content)
    );
  }
  return false;
}

function buildReactTranspilerHtml(options: {
  entryPath: string;
  modules: Record<string, string>;
  css: string;
}): string {
  const payloadJson = safeJsonForScript({
    entryPath: options.entryPath,
    modules: options.modules,
  });

  return `<!DOCTYPE html>
<html lang="fa">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${CONSOLE_SNIPPET}${PREVIEW_STUDIO_BRIDGE_SCRIPT}
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Vazirmatn:wght@300;400;500;600;700;800&display=swap" rel="stylesheet" media="print" onload="this.media='all'" />
  <script src="https://cdn.tailwindcss.com"></script>
  <script src="https://unpkg.com/react@18/umd/react.production.min.js" crossorigin></script>
  <script src="https://unpkg.com/react-dom@18/umd/react-dom.production.min.js" crossorigin></script>
  <script src="https://unpkg.com/@babel/standalone/babel.min.js" crossorigin></script>
  <script src="https://unpkg.com/lucide@latest/dist/umd/lucide.min.js" crossorigin></script>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      font-family: 'Vazirmatn', 'Inter', system-ui, -apple-system, sans-serif;
    }
    #root { min-height: 100vh; }
    ${options.css}
  </style>
</head>
<body class="bg-zinc-950 text-zinc-100 antialiased">
  <div id="root"></div>
  ${ERROR_BOUNDARY_UI}
  <script id="__oh-virtual-modules" type="application/json">${payloadJson}</script>
  <script>
  (function() {
    function reportError(err) {
      var text = err && err.stack ? String(err.stack) : String(err && err.message ? err.message : err);
      console.error(text);
      if (typeof window.__ohShowErrorBoundary === "function") {
        window.__ohShowErrorBoundary(text);
      }
    }

    function bootReactPreview() {
      if (!window.React || !window.ReactDOM || !window.Babel) {
        reportError(new Error("Preview runtime libraries (React 18 / Babel Standalone) could not be loaded. Check your network connection."));
        return;
      }

      var React = window.React;
      var ReactDOM = window.ReactDOM;

      // Universal Lucide React icon proxy: renders real Lucide vector paths when
      // available in window.lucide.icons, or a crisp semantic SVG fallback so
      // arbitrary icon imports NEVER crash component rendering.
      function createLucideComponent(iconName) {
        var Comp = React.forwardRef(function(props, ref) {
          var size = (props && props.size) || 20;
          var strokeWidth = (props && props.strokeWidth) || 2;
          var color = (props && props.color) || "currentColor";
          var className = (props && props.className) || "";
          var style = (props && props.style) || undefined;
          var rest = Object.assign({}, props);
          delete rest.size;
          delete rest.strokeWidth;
          delete rest.color;

          var def = window.lucide && window.lucide.icons && (window.lucide.icons[iconName] || window.lucide.icons[iconName.replace(/Icon$/, "")]);
          if (Array.isArray(def)) {
            var children = def.map(function(node, idx) {
              if (Array.isArray(node) && typeof node[0] === "string") {
                return React.createElement(node[0], Object.assign({ key: idx }, node[1] || {}));
              }
              return null;
            });
            return React.createElement(
              "svg",
              Object.assign({}, rest, {
                ref: ref,
                xmlns: "http://www.w3.org/2000/svg",
                width: size,
                height: size,
                viewBox: "0 0 24 24",
                fill: "none",
                stroke: color,
                strokeWidth: strokeWidth,
                strokeLinecap: "round",
                strokeLinejoin: "round",
                className: className,
                style: style
              }),
              children
            );
          }

          return React.createElement(
            "svg",
            Object.assign({}, rest, {
              ref: ref,
              xmlns: "http://www.w3.org/2000/svg",
              width: size,
              height: size,
              viewBox: "0 0 24 24",
              fill: "none",
              stroke: color,
              strokeWidth: strokeWidth,
              strokeLinecap: "round",
              strokeLinejoin: "round",
              className: className,
              style: style
            }),
            React.createElement("circle", { cx: "12", cy: "12", r: "9" }),
            React.createElement("path", { d: "M12 8v4l2.5 2.5" })
          );
        });
        Comp.displayName = iconName;
        return Comp;
      }

      var lucideCache = {};
      var lucideProxy = new Proxy({ __esModule: true }, {
        get: function(target, prop) {
          if (prop in target) return target[prop];
          if (typeof prop !== "string" || prop === "then") return undefined;
          if (!lucideCache[prop]) lucideCache[prop] = createLucideComponent(prop);
          return lucideCache[prop];
        }
      });

      // Lightweight framer-motion shim so motion.div / AnimatePresence work cleanly
      var motionCache = {};
      var motionProxy = new Proxy({}, {
        get: function(_t, tag) {
          if (typeof tag !== "string") return undefined;
          if (!motionCache[tag]) {
            motionCache[tag] = React.forwardRef(function(props, ref) {
              var clean = Object.assign({}, props);
              delete clean.initial;
              delete clean.animate;
              delete clean.exit;
              delete clean.transition;
              delete clean.variants;
              delete clean.whileHover;
              delete clean.whileTap;
              delete clean.whileInView;
              delete clean.viewport;
              delete clean.layout;
              delete clean.layoutId;
              return React.createElement(tag, Object.assign(clean, { ref: ref }), props && props.children);
            });
          }
          return motionCache[tag];
        }
      });

      function clsxJoin() {
        var out = [];
        for (var i = 0; i < arguments.length; i++) {
          var a = arguments[i];
          if (!a) continue;
          if (typeof a === "string" || typeof a === "number") out.push(String(a));
          else if (Array.isArray(a)) out.push(clsxJoin.apply(null, a));
          else if (typeof a === "object") {
            Object.keys(a).forEach(function(k) { if (a[k]) out.push(k); });
          }
        }
        return out.join(" ");
      }

      var rawPayload = JSON.parse(document.getElementById("__oh-virtual-modules").textContent || "{}");
      var rawModules = rawPayload.modules || {};
      var entryPath = rawPayload.entryPath || "App.tsx";

      function normalizeModPath(p) {
        return String(p || "").replace(/^\\.\\/+/, "").replace(/^\\/+/, "");
      }

      function resolveVirtualPath(fromFile, spec) {
        var cleanSpec = spec;
        if (spec.startsWith(".")) {
          var dirParts = normalizeModPath(fromFile).split("/");
          dirParts.pop();
          var relParts = spec.split("/");
          for (var i = 0; i < relParts.length; i++) {
            var seg = relParts[i];
            if (!seg || seg === ".") continue;
            if (seg === "..") dirParts.pop();
            else dirParts.push(seg);
          }
          cleanSpec = dirParts.join("/");
        } else {
          cleanSpec = spec.replace(/^@\\//, "src/");
        }
        var candidates = [
          cleanSpec,
          cleanSpec + ".tsx",
          cleanSpec + ".ts",
          cleanSpec + ".jsx",
          cleanSpec + ".js",
          cleanSpec + "/index.tsx",
          cleanSpec + "/index.jsx",
          cleanSpec.replace(/^src\\//, ""),
          cleanSpec.replace(/^src\\//, "") + ".tsx",
          cleanSpec.replace(/^src\\//, "") + ".jsx"
        ];
        for (var c = 0; c < candidates.length; c++) {
          if (Object.prototype.hasOwnProperty.call(rawModules, candidates[c])) {
            return candidates[c];
          }
        }
        return null;
      }

      var evaluated = {};

      function customRequire(fromFile, spec) {
        if (spec === "react") {
          return Object.assign({ __esModule: true, default: React }, React);
        }
        if (spec === "react-dom" || spec === "react-dom/client") {
          return Object.assign({ __esModule: true, default: ReactDOM }, ReactDOM);
        }
        if (spec === "lucide-react") {
          return lucideProxy;
        }
        if (spec === "framer-motion") {
          return {
            __esModule: true,
            motion: motionProxy,
            AnimatePresence: function(p) { return p ? p.children : null; },
            useAnimation: function() { return { start: function() { return Promise.resolve(); }, stop: function() {} }; },
            useInView: function() { return true; },
            useScroll: function() { return { scrollY: { get: function() { return 0; } }, scrollYProgress: { get: function() { return 0; } } }; },
            useTransform: function(_v, _i, out) { return Array.isArray(out) ? out[0] : 0; }
          };
        }
        if (spec === "clsx" || spec === "tailwind-merge" || spec === "classnames") {
          return { __esModule: true, default: clsxJoin, clsx: clsxJoin, twMerge: clsxJoin, cn: clsxJoin };
        }
        if (spec.endsWith(".css")) {
          return {};
        }
        var resolved = resolveVirtualPath(fromFile, spec);
        if (resolved) {
          return evaluateModule(resolved);
        }
        // Graceful proxy fallback for unknown UI helper packages so imports don't crash
        return lucideProxy;
      }

      function evaluateModule(modPath) {
        var norm = normalizeModPath(modPath);
        if (evaluated[norm]) return evaluated[norm].exports;
        var source = rawModules[norm];
        if (typeof source !== "string") {
          throw new Error("Module not found: " + modPath);
        }

        var tsxFilename = /\.(tsx|jsx)$/i.test(norm)
          ? norm
          : norm.replace(/\.(ts|js|mjs|cjs)$/i, "") + ".tsx";
        var compiled = "";
        try {
          compiled = window.Babel.transform(source, {
            filename: tsxFilename,
            presets: [
              "typescript",
              ["react", { runtime: "classic" }],
              ["env", { modules: "commonjs" }]
            ]
          }).code;
        } catch (syntaxErr) {
          var detail = syntaxErr && syntaxErr.message ? syntaxErr.message : String(syntaxErr);
          throw new Error("[JSX/TSX SyntaxError in " + norm + "]\\n" + detail);
        }

        var mod = { exports: {} };
        evaluated[norm] = mod;
        var localRequire = function(spec) { return customRequire(norm, spec); };
        var fn = new Function("require", "module", "exports", "React", "ReactDOM", compiled + "\\n;if(typeof App!=='undefined'&&!module.exports.default){module.exports.default=App;}");
        fn(localRequire, mod, mod.exports, React, ReactDOM);
        return mod.exports;
      }

      try {
        var entryExports = evaluateModule(entryPath);
        var RootComponent =
          (entryExports && entryExports.default) ||
          (entryExports && entryExports.App) ||
          window.App ||
          null;

        if (!RootComponent && entryExports && typeof entryExports === "object") {
          var keys = Object.keys(entryExports);
          for (var k = 0; k < keys.length; k++) {
            var candidate = entryExports[keys[k]];
            if (typeof candidate === "function" && /^[A-Z]/.test(keys[k])) {
              RootComponent = candidate;
              break;
            }
          }
        }

        if (typeof RootComponent !== "function" && !(RootComponent && typeof RootComponent === "object")) {
          var rootElCheck = document.getElementById("root");
          if (rootElCheck && rootElCheck.children.length > 0) {
            if (typeof window.__ohNotifyPreviewReady === "function") window.__ohNotifyPreviewReady();
            return;
          }
          throw new Error("No React root component found. Export a default component (e.g. export default function App() { ... }).");
        }

        // Class ErrorBoundary to catch synchronous & lifecycle render crashes
        function PreviewErrorBoundary(props) {
          React.Component.call(this, props);
          this.state = { hasError: false };
        }
        PreviewErrorBoundary.prototype = Object.create(React.Component.prototype);
        PreviewErrorBoundary.prototype.constructor = PreviewErrorBoundary;
        PreviewErrorBoundary.getDerivedStateFromError = function() {
          return { hasError: true };
        };
        PreviewErrorBoundary.prototype.componentDidCatch = function(error) {
          reportError(error);
        };
        PreviewErrorBoundary.prototype.render = function() {
          if (this.state.hasError) return null;
          return this.props.children;
        };

        var container = document.getElementById("root");
        var root = ReactDOM.createRoot(container);
        root.render(
          React.createElement(
            PreviewErrorBoundary,
            null,
            typeof RootComponent === "function"
              ? React.createElement(RootComponent)
              : RootComponent
          )
        );
        if (typeof window.__ohNotifyPreviewReady === "function") {
          window.__ohNotifyPreviewReady();
        }
      } catch (err) {
        reportError(err);
      }
    }

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", bootReactPreview);
    } else {
      bootReactPreview();
    }
  })();
  </script>
</body>
</html>`;
}

/**
 * Phase 4.1: Standalone Universal Live Runner generator for raw code strings.
 */
export function generatePreviewHtml(
  code: string,
  type: "react" | "html" | "game" = "react",
  extraCss = "",
): string {
  const trimmed = code.trim();
  if (!trimmed) return "";

  if (type === "html" || type === "game" || /^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return inlineAssets(trimmed, extraCss ? [{ path: "styles.css", language: "css", content: extraCss }] : []);
  }

  return buildReactTranspilerHtml({
    entryPath: "App.tsx",
    modules: { "App.tsx": code },
    css: extraCss,
  });
}

/**
 * Builds runnable HTML from an array of virtual project files (HTML, CSS, JS, JSX, TSX, TS).
 */
export function buildPreviewHtml(files: VirtualFile[]): {
  html: string;
  entry?: string;
  runnable: boolean;
} {
  if (files.length === 0) {
    return { html: "", runnable: false };
  }

  const reactFiles = files.filter(isReactLikeFile);
  const htmlEntry =
    files.find((f) => f.path === "index.html") ?? files.find((f) => f.language === "html");

  // If the project has JSX/TSX files and no standalone non-React index.html (or index.html is just a Vite mount shell),
  // compile and mount with the Universal React 18 + Babel + Tailwind Live Runner!
  const htmlIsMountShellOnly =
    htmlEntry &&
    reactFiles.length > 0 &&
    /id=["'](?:root|app)["']/i.test(htmlEntry.content);

  if (htmlEntry && !htmlIsMountShellOnly) {
    return {
      html: inlineAssets(htmlEntry.content, files),
      entry: htmlEntry.path,
      runnable: true,
    };
  }

  const css = files
    .filter((f) => f.language === "css" || f.path.endsWith(".css"))
    .map((f) => f.content)
    .join("\n");

  if (reactFiles.length > 0) {
    const preferredOrder = [
      "App.tsx",
      "src/App.tsx",
      "App.jsx",
      "src/App.jsx",
      "index.tsx",
      "src/index.tsx",
      "main.tsx",
      "src/main.tsx",
    ];
    const normalizedMap: Record<string, string> = {};
    for (const rf of reactFiles) {
      normalizedMap[rf.path.replace(/^\.?\//, "")] = rf.content;
    }
    // Exclude pure Vite bootstrap files (`createRoot(...).render(<App />)`) when `App.tsx` exists alongside them
    const hasDedicatedApp = Boolean(
      normalizedMap["App.tsx"] ||
        normalizedMap["src/App.tsx"] ||
        normalizedMap["App.jsx"] ||
        normalizedMap["src/App.jsx"],
    );
    const chosenEntry =
      preferredOrder.find((p) => {
        if (!normalizedMap[p]) return false;
        if (hasDedicatedApp && /^(src\/)?(main|index)\.(tsx|jsx)$/.test(p)) return false;
        return true;
      }) ?? reactFiles[0]!.path.replace(/^\.?\//, "");

    return {
      entry: chosenEntry,
      runnable: true,
      html: buildReactTranspilerHtml({
        entryPath: chosenEntry,
        modules: normalizedMap,
        css,
      }),
    };
  }

  const js = files
    .filter((f) => f.language === "javascript")
    .map((f) => f.content)
    .join("\n");
  const fonts =
    "font-family:'Vazirmatn',Inter,system-ui,-apple-system,sans-serif;margin:0;background:#0b0e15;color:#e9edf9;min-height:100vh;display:grid;place-items:center;padding:2rem;";
  const body =
    js || css
      ? `<div id="app"></div>`
      : `<div style="${fonts}"><p style="color:#939bb1;font-size:13px">No runnable HTML, CSS, JS, or React JSX/TSX found in this response.</p></div>`;

  return {
    entry: files[0]?.path,
    runnable: Boolean(js || css),
    html: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style>${CONSOLE_SNIPPET}${PREVIEW_STUDIO_BRIDGE_SCRIPT}</head><body>${body}${ERROR_BOUNDARY_UI}<script>${js}</script></body></html>`,
  };
}
