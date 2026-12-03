// Isolated opaque-origin iframe compiler for 21st.dev React/TSX components.
//
// Security model:
// - Never runs eval() or Function() in the parent OpenHarnex window.
// - Generates self-contained HTML loaded exclusively inside `<iframe sandbox="allow-scripts">`
//   (WITHOUT allow-same-origin), giving each component a unique opaque null origin.
// - Pre-loads extra non-builtin npm packages via `esm.sh` inside the sandboxed
//   iframe when needed, with built-in shims for React 18, lucide-react,
//   framer-motion / motion/react, clsx, tailwind-merge, cva, zod, and @/lib/utils.

import type { ImportedComponentAsset } from "../engine/types";
import { SANDBOX_SHIMMED_PACKAGES } from "./analyzer";

export interface SandboxCompileOptions {
  asset: ImportedComponentAsset;
  instanceId: string;
  componentProps?: Record<string, unknown>;
  variantName?: string;
  themeMode?: "auto" | "light" | "dark";
  preferDemo?: boolean;
  interactive?: boolean;
  accentHex?: string;
  fontFamily?: string;
  radius?: string;
}

function sanitizeToken(raw: string | undefined, fallback: string): string {
  const s = (raw ?? "").trim();
  if (!s || /[{};<>\\]/.test(s)) return fallback;
  return s.slice(0, 120);
}

function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function detectExtraEsmPackages(asset: ImportedComponentAsset): string[] {
  const extras = new Set<string>();
  for (const pkg of Object.keys(asset.dependencies ?? {})) {
    if (!SANDBOX_SHIMMED_PACKAGES.has(pkg) && pkg !== "tw-animate-css" && pkg !== "tailwindcss-animate") {
      extras.add(pkg);
    }
  }
  return Array.from(extras).slice(0, 12);
}

export function compileTwentyFirstSandboxHtml(opts: SandboxCompileOptions): string {
  const { asset, instanceId, componentProps = {}, variantName = "", themeMode = "auto", preferDemo = true, interactive = true } = opts;
  const extraPkgs = detectExtraEsmPackages(asset);
  const darkClass = themeMode === "dark" ? "dark" : "";
  const primaryLight = sanitizeToken(opts.accentHex, "#5a45f2");
  const primaryDark = sanitizeToken(opts.accentHex, "#7c6af7");
  const fontStack = sanitizeToken(opts.fontFamily, "Inter, ui-sans-serif, system-ui, -apple-system, sans-serif");
  const radiusVal = sanitizeToken(opts.radius, "0.75rem");

  const modules: Record<string, string> = {};
  for (const f of asset.files) {
    modules[f.path.replace(/^\.?\//, "").replace(/^src\//, "")] = f.content;
  }

  const cssVarsEntries = Object.entries(asset.cssVars ?? {})
    .map(([k, v]) => `${k.startsWith("--") ? k : `--${k}`}: ${v};`)
    .join(" ");

  const payload = safeJson({
    instanceId,
    entryPath: asset.entryPath.replace(/^\.?\//, "").replace(/^src\//, ""),
    demoPath: asset.demoPath?.replace(/^\.?\//, "").replace(/^src\//, "") ?? "",
    modules,
    componentProps,
    variantName,
    preferDemo,
    extraPkgs,
  });

  const esmPreloadScript =
    extraPkgs.length > 0
      ? `<script type="module">
        window.__hxEsmDeps = window.__hxEsmDeps || {};
        (async () => {
          const pkgs = ${safeJson(extraPkgs)};
          await Promise.allSettled(pkgs.map(async (pkg) => {
            try {
              const mod = await import("https://esm.sh/" + pkg + "?external=react,react-dom&bundle");
              window.__hxEsmDeps[pkg] = mod;
            } catch (e) {
              console.warn("[21st sandbox] Could not load " + pkg + " from esm.sh:", e);
            }
          }));
          if (typeof window.__hxBoot21st === "function") window.__hxBoot21st();
        })();
      </script>`
      : "";

  return `<!doctype html>
<html lang="en" class="${darkClass}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <script src="https://cdn.tailwindcss.com"></script>
  <script>
    tailwind.config = {
      darkMode: "class",
      theme: {
        extend: {
          colors: {
            border: "var(--border)",
            input: "var(--input)",
            ring: "var(--ring)",
            background: "var(--background)",
            foreground: "var(--foreground)",
            primary: { DEFAULT: "var(--primary)", foreground: "var(--primary-foreground)" },
            secondary: { DEFAULT: "var(--secondary)", foreground: "var(--secondary-foreground)" },
            destructive: { DEFAULT: "var(--destructive)", foreground: "var(--destructive-foreground)" },
            muted: { DEFAULT: "var(--muted)", foreground: "var(--muted-foreground)" },
            accent: { DEFAULT: "var(--accent)", foreground: "var(--accent-foreground)" },
            card: { DEFAULT: "var(--card)", foreground: "var(--card-foreground)" }
          },
          borderRadius: {
            lg: "var(--radius)",
            md: "calc(var(--radius) - 2px)",
            sm: "calc(var(--radius) - 4px)"
          }
        }
      }
    };
  </script>
  <script src="https://unpkg.com/react@18/umd/react.production.min.js" crossorigin></script>
  <script src="https://unpkg.com/react-dom@18/umd/react-dom.production.min.js" crossorigin></script>
  <script src="https://unpkg.com/@babel/standalone/babel.min.js" crossorigin></script>
  <script src="https://unpkg.com/lucide@latest/dist/umd/lucide.min.js" crossorigin></script>
  <style>
    :root {
      --background: #ffffff;
      --foreground: #0b1020;
      --card: #ffffff;
      --card-foreground: #0b1020;
      --primary: ${primaryLight};
      --primary-foreground: #ffffff;
      --secondary: #f2f4fa;
      --secondary-foreground: #1e293b;
      --muted: #f2f4fa;
      --muted-foreground: #64748b;
      --accent: #f2f4fa;
      --accent-foreground: #0b1020;
      --destructive: #ef4444;
      --destructive-foreground: #ffffff;
      --border: rgba(15, 23, 42, 0.12);
      --input: rgba(15, 23, 42, 0.14);
      --ring: ${primaryLight};
      --radius: ${radiusVal};
      ${cssVarsEntries}
    }
    html.dark {
      --background: #0b0d14;
      --foreground: #f8fafc;
      --card: #121624;
      --card-foreground: #f8fafc;
      --primary: ${primaryDark};
      --primary-foreground: #ffffff;
      --secondary: #1e2436;
      --secondary-foreground: #f8fafc;
      --muted: #1e2436;
      --muted-foreground: #94a3b8;
      --accent: #1e2436;
      --accent-foreground: #f8fafc;
      --destructive: #f87171;
      --destructive-foreground: #0b0d14;
      --border: rgba(255, 255, 255, 0.14);
      --input: rgba(255, 255, 255, 0.16);
      --ring: ${primaryDark};
    }
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: transparent;
      color: var(--foreground);
      font-family: ${fontStack};
      overflow-x: hidden;
      ${interactive ? "" : "pointer-events: none; user-select: none;"}
    }
    @keyframes hxFadeIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
    .animate-in { animation: hxFadeIn 220ms cubic-bezier(0.22, 1, 0.36, 1) both; }
    ${asset.customCss ?? ""}
  </style>
</head>
<body>
  <div id="root"></div>
  <div id="hx-error" style="display:none;padding:12px;border-radius:10px;border:1px solid rgba(239,68,68,0.4);background:rgba(239,68,68,0.08);color:#dc2626;font:12px/1.5 ui-monospace,monospace;white-space:pre-wrap;"></div>
  <script id="__hx-payload" type="application/json">${payload}</script>
  ${esmPreloadScript}
  <script>
  (function() {
    var payload = JSON.parse(document.getElementById("__hx-payload").textContent || "{}");
    var currentProps = Object.assign({}, payload.componentProps || {});
    var currentVariant = payload.variantName || "";
    var rootInstance = null;
    var resolvedComp = null;

    function notify(type, data) {
      try {
        parent.postMessage(Object.assign({ __hx21: true, instanceId: payload.instanceId, type: type }, data || {}), "*");
      } catch (e) {}
    }

    function showErr(err) {
      var msg = err && err.message ? String(err.message) : String(err || "Unknown error");
      var el = document.getElementById("hx-error");
      if (el) { el.style.display = "block"; el.textContent = msg; }
      notify("error", { message: msg });
    }

    function reportHeight() {
      var root = document.getElementById("root");
      var h = Math.max(48, Math.ceil((root && root.scrollHeight) || document.documentElement.scrollHeight || 120));
      notify("height", { height: h });
    }

    function mountApp() {
      if (!window.React || !window.ReactDOM || !window.Babel) {
        showErr("React / Babel runtime could not be loaded inside the preview sandbox.");
        return;
      }
      var React = window.React;
      var ReactDOM = window.ReactDOM;

      function clsx() {
        var out = [];
        for (var i = 0; i < arguments.length; i++) {
          var a = arguments[i];
          if (!a) continue;
          if (typeof a === "string" || typeof a === "number") out.push(String(a));
          else if (Array.isArray(a)) { var sub = clsx.apply(null, a); if (sub) out.push(sub); }
          else if (typeof a === "object") {
            for (var k in a) if (Object.prototype.hasOwnProperty.call(a, k) && a[k]) out.push(k);
          }
        }
        return out.join(" ");
      }
      function twMerge() { return clsx.apply(null, arguments); }
      function cn() { return twMerge(clsx.apply(null, arguments)); }
      function cva(base, config) {
        return function(props) {
          var classes = [base || ""];
          var variants = (config && config.variants) || {};
          var defaults = (config && config.defaultVariants) || {};
          var p = props || {};
          for (var key in variants) {
            var val = p[key] !== undefined ? p[key] : defaults[key];
            if (val !== undefined && variants[key] && variants[key][val]) classes.push(variants[key][val]);
          }
          if (p.className) classes.push(p.className);
          if (p.class) classes.push(p.class);
          return cn(classes);
        };
      }

      function createLucide(iconName) {
        var Comp = React.forwardRef(function(props, ref) {
          var p = props || {};
          var size = p.size || 18;
          var strokeWidth = p.strokeWidth || 2;
          var color = p.color || "currentColor";
          var rest = Object.assign({}, p);
          delete rest.size; delete rest.strokeWidth; delete rest.color;
          var def = window.lucide && window.lucide.icons && (window.lucide.icons[iconName] || window.lucide.icons[iconName.replace(/Icon$/, "")]);
          if (Array.isArray(def)) {
            return React.createElement("svg", Object.assign({}, rest, {
              ref: ref, xmlns: "http://www.w3.org/2000/svg", width: size, height: size, viewBox: "0 0 24 24",
              fill: "none", stroke: color, strokeWidth: strokeWidth, strokeLinecap: "round", strokeLinejoin: "round"
            }), def.map(function(node, idx) {
              return Array.isArray(node) && typeof node[0] === "string"
                ? React.createElement(node[0], Object.assign({ key: idx }, node[1] || {}))
                : null;
            }));
          }
          return React.createElement("svg", Object.assign({}, rest, {
            ref: ref, xmlns: "http://www.w3.org/2000/svg", width: size, height: size, viewBox: "0 0 24 24",
            fill: "none", stroke: color, strokeWidth: strokeWidth, strokeLinecap: "round", strokeLinejoin: "round"
          }), React.createElement("circle", { cx: "12", cy: "12", r: "8" }));
        });
        Comp.displayName = iconName;
        return Comp;
      }
      var lucideCache = {};
      var lucideProxy = new Proxy({ __esModule: true }, {
        get: function(t, prop) {
          if (prop in t) return t[prop];
          if (typeof prop !== "string" || prop === "then") return undefined;
          return lucideCache[prop] || (lucideCache[prop] = createLucide(prop));
        }
      });

      var motionCache = {};
      function MotionElem(tag) {
        return React.forwardRef(function(props, ref) {
          var p = Object.assign({}, props);
          var initial = p.initial;
          var animate = p.animate;
          var transition = p.transition || {};
          var whileHover = p.whileHover;
          delete p.initial; delete p.animate; delete p.exit; delete p.transition;
          delete p.variants; delete p.whileHover; delete p.whileTap; delete p.whileInView;
          delete p.viewport; delete p.layout; delete p.layoutId;
          var _s = React.useState(false), mounted = _s[0], setMounted = _s[1];
          var _h = React.useState(false), hovered = _h[0], setHovered = _h[1];
          React.useEffect(function() {
            var id = requestAnimationFrame(function() { setMounted(true); });
            return function() { cancelAnimationFrame(id); };
          }, []);
          var activeStyle = mounted ? animate : initial;
          var extra = {};
          if (activeStyle && typeof activeStyle === "object") {
            if (activeStyle.opacity !== undefined) extra.opacity = activeStyle.opacity;
            var tx = activeStyle.x || 0, ty = activeStyle.y || 0, sc = activeStyle.scale;
            if (tx || ty || sc !== undefined) {
              extra.transform = "translate3d(" + tx + "px," + ty + "px,0)" + (sc !== undefined ? " scale(" + sc + ")" : "");
            }
          }
          if (hovered && whileHover && typeof whileHover === "object") {
            if (whileHover.scale !== undefined) extra.transform = "scale(" + whileHover.scale + ")";
          }
          var dur = (transition.duration || 0.32) + "s";
          p.style = Object.assign({ transition: "transform " + dur + " cubic-bezier(0.22,1,0.36,1), opacity " + dur + " ease" }, extra, p.style || {});
          var origEnter = p.onMouseEnter, origLeave = p.onMouseLeave;
          p.onMouseEnter = function(e) { setHovered(true); if (origEnter) origEnter(e); };
          p.onMouseLeave = function(e) { setHovered(false); if (origLeave) origLeave(e); };
          return React.createElement(tag, Object.assign(p, { ref: ref }), props && props.children);
        });
      }
      var motionProxy = new Proxy({}, {
        get: function(_t, tag) {
          if (typeof tag !== "string") return undefined;
          return motionCache[tag] || (motionCache[tag] = MotionElem(tag));
        }
      });
      var framerShim = {
        __esModule: true,
        motion: motionProxy,
        m: motionProxy,
        AnimatePresence: function(props) { return props && props.children ? props.children : null; },
        MotionConfig: function(props) { return props && props.children ? props.children : null; },
        useAnimation: function() { return { start: function(){}, stop: function(){}, set: function(){} }; },
        useInView: function() { return true; },
        useReducedMotion: function() { return false; },
        useMotionValue: function(v) { return { get: function(){ return v; }, set: function(){} }; },
        useTransform: function(v) { return v; },
        useSpring: function(v) { return v; },
        useScroll: function() { return { scrollY: { get: function(){ return 0; } }, scrollYProgress: { get: function(){ return 0; } } }; }
      };

      var slotShim = {
        __esModule: true,
        Slot: React.forwardRef(function(props, ref) {
          var child = props && props.children;
          if (React.isValidElement(child)) {
            var merged = Object.assign({}, props, child.props, { ref: ref, className: cn(props.className, child.props.className) });
            delete merged.children;
            return React.cloneElement(child, merged, child.props.children);
          }
          return React.createElement("span", Object.assign({}, props, { ref: ref }), child);
        })
      };

      var compiledModules = {};
      function norm(p) { return String(p || "").replace(/^\\.\\//, "").replace(/^src\\//, ""); }
      function resolveLocal(from, spec) {
        var base = [];
        if (spec.indexOf("@/") === 0 || spec.indexOf("~/") === 0) {
          base = norm(spec.slice(2)).split("/");
        } else {
          base = norm(from).split("/");
          base.pop();
          var parts = spec.split("/");
          for (var i = 0; i < parts.length; i++) {
            if (parts[i] === "." || !parts[i]) continue;
            if (parts[i] === "..") base.pop();
            else base.push(parts[i]);
          }
        }
        var target = base.join("/");
        var exts = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts"];
        for (var j = 0; j < exts.length; j++) {
          if (payload.modules[target + exts[j]] !== undefined) return target + exts[j];
        }
        return null;
      }

      function req(from, spec) {
        if (spec === "react") return React;
        if (spec === "react-dom" || spec === "react-dom/client") return ReactDOM;
        if (spec === "react/jsx-runtime") return { jsx: React.createElement, jsxs: React.createElement, Fragment: React.Fragment };
        if (spec === "lucide-react") return lucideProxy;
        if (spec === "framer-motion" || spec === "motion" || spec === "motion/react") return framerShim;
        if (spec === "clsx") return Object.assign(clsx, { __esModule: true, clsx: clsx, default: clsx });
        if (spec === "tailwind-merge") return { __esModule: true, twMerge: twMerge, default: twMerge };
        if (spec === "class-variance-authority") return { __esModule: true, cva: cva };
        if (spec === "@radix-ui/react-slot") return slotShim;
        if (spec === "next/link") {
          return { __esModule: true, default: function Link(p) { return React.createElement("a", Object.assign({}, p, { href: p.href || "#" }), p.children); } };
        }
        if (spec === "next/image") {
          return { __esModule: true, default: function Img(p) { return React.createElement("img", Object.assign({}, p)); } };
        }
        if (spec === "next/navigation") {
          return { __esModule: true, usePathname: function(){ return "/"; }, useRouter: function(){ return { push: function(){}, replace: function(){} }; } };
        }
        if (spec === "@/lib/utils" || spec === "lib/utils" || spec.endsWith("/lib/utils")) {
          return { __esModule: true, cn: cn };
        }
        if (spec.endsWith(".css")) return {};
        if (spec.indexOf(".") === 0 || spec.indexOf("@/") === 0 || spec.indexOf("~/") === 0) {
          var found = resolveLocal(from, spec);
          if (found) return loadMod(found);
          throw new Error("Missing internal module: " + spec);
        }
        var esm = window.__hxEsmDeps || {};
        if (esm[spec]) return esm[spec];
        for (var k in esm) if (spec.indexOf(k + "/") === 0 || k === spec) return esm[k];
        throw new Error("Package not loaded in sandbox: " + spec);
      }

      function loadMod(path) {
        var clean = norm(path);
        if (compiledModules[clean]) return compiledModules[clean].exports;
        var source = payload.modules[clean];
        if (source === undefined) throw new Error("Module not found: " + clean);
        var mod = { exports: {} };
        compiledModules[clean] = mod;
        var transformed = window.Babel.transform(source, {
          filename: clean,
          presets: ["typescript", "react", "env"],
          plugins: []
        }).code;
        var fn = new Function("require", "module", "exports", "React", transformed);
        fn(function(s) { return req(clean, s); }, mod, mod.exports, React);
        return mod.exports;
      }

      function pickExport(exportsObj) {
        if (!exportsObj) return null;
        if (typeof exportsObj === "function") return exportsObj;
        if (typeof exportsObj.default === "function") return exportsObj.default;
        for (var k in exportsObj) {
          if (/^[A-Z]/.test(k) && typeof exportsObj[k] === "function") return exportsObj[k];
        }
        return null;
      }

      try {
        var targetMod = loadMod(payload.entryPath);
        var mainComp = pickExport(targetMod);
        var demoMod = payload.demoPath ? loadMod(payload.demoPath) : null;
        var demoComp = demoMod ? pickExport(demoMod) : null;
        var hasCustomProps = Object.keys(currentProps).length > 0 || Boolean(currentVariant);
        resolvedComp = (!hasCustomProps && payload.preferDemo && demoComp) ? demoComp : (mainComp || demoComp);
        if (!resolvedComp) throw new Error("No React component export found in " + payload.entryPath);

        var Boundary = (function() {
          function B(props) { React.Component.call(this, props); this.state = { err: null }; }
          B.prototype = Object.create(React.Component.prototype);
          B.getDerivedStateFromError = function(err) { return { err: err }; };
          B.prototype.componentDidCatch = function(err) { showErr(err); };
          B.prototype.render = function() {
            if (this.state.err) return null;
            return this.props.children;
          };
          return B;
        })();

        function renderCurrent() {
          if (!resolvedComp) return;
          var propsToPass = Object.assign({}, currentProps);
          if (currentVariant && propsToPass.variant === undefined) propsToPass.variant = currentVariant;
          var elem = React.createElement(Boundary, null, React.createElement(resolvedComp, propsToPass));
          if (!rootInstance) rootInstance = ReactDOM.createRoot(document.getElementById("root"));
          rootInstance.render(elem);
          setTimeout(reportHeight, 30);
          setTimeout(reportHeight, 250);
        }

        window.__hxRender21st = renderCurrent;
        renderCurrent();
        if (typeof ResizeObserver !== "undefined") {
          new ResizeObserver(reportHeight).observe(document.getElementById("root"));
        }
        notify("ready", {});
      } catch (err) {
        showErr(err);
      }
    }

    window.addEventListener("message", function(ev) {
      if (!ev || !ev.data || ev.data.__hx21Update !== true) return;
      if (ev.data.instanceId !== payload.instanceId) return;
      if (ev.data.props && typeof ev.data.props === "object") currentProps = Object.assign({}, ev.data.props);
      if (typeof ev.data.variantName === "string") currentVariant = ev.data.variantName;
      if (ev.data.themeMode === "dark") document.documentElement.classList.add("dark");
      else if (ev.data.themeMode === "light") document.documentElement.classList.remove("dark");
      if (typeof window.__hxRender21st === "function") window.__hxRender21st();
    });

    var booted = false;
    function bootOnce() {
      if (booted) return;
      if (payload.extraPkgs && payload.extraPkgs.length && !window.__hxEsmLoaded) return;
      booted = true;
      mountApp();
    }
    window.__hxBoot21st = function() {
      window.__hxEsmLoaded = true;
      bootOnce();
    };
    if (!payload.extraPkgs || payload.extraPkgs.length === 0) {
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootOnce);
      else bootOnce();
    } else {
      // Fallback timeout if esm.sh takes > 4s
      setTimeout(function() { window.__hxEsmLoaded = true; bootOnce(); }, 4000);
    }
  })();
  </script>
</body>
</html>`;
}
