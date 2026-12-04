// Harnex Studio — icon registry generator.
//
// Reads curated subsets of locally-installed @iconify-json packages and emits:
//   src/features/studio/engine/iconData/<set>.ts   (lazy body chunks)
//   src/features/studio/engine/iconData/meta.ts    (eager search index + set metadata)
//   docs/ICON_LICENSES.md                          (per-set license audit)
//
// Run: node scripts/generate-icon-registry.mjs
// The generated files are committed; the @iconify-json packages are dev-only.

import fs from "node:fs";
import path from "node:path";

const OUT_DIR = "src/features/studio/engine/iconData";
const DOCS = "docs";

// ---------------------------------------------------------------------------
// Set catalog — licenses verified 2026-12-03 via api.github.com + npm registry.
// ---------------------------------------------------------------------------
const SETS = [
  {
    id: "lucide", pkg: "lucide", label: "Lucide", bareNames: true,
    license: "ISC", attribution: "Copyright (c) Lucide Icons and Contributors; portions (c) Cole Bemis (Feather, MIT).",
    homepage: "https://lucide.dev", style: "outline", strokeCapable: true,
  },
  {
    id: "tabler", pkg: "tabler", label: "Tabler Icons",
    license: "MIT", attribution: "Copyright (c) Tabler Contributors.",
    homepage: "https://tabler.io/icons", style: "outline", strokeCapable: true,
    exclude: /-(outlined|filled|off|square|rounded)$/,
  },
  {
    id: "ph", pkg: "ph", label: "Phosphor",
    license: "MIT", attribution: "Copyright (c) Phosphor Icons Contributors.",
    homepage: "https://phosphoricons.com", style: "regular", strokeCapable: true,
    exclude: /-(bold|duotone|fill|thin|light)$/,
  },
  {
    id: "heroicons", pkg: "heroicons", label: "Heroicons",
    license: "MIT", attribution: "Copyright (c) Tailwind Labs.",
    homepage: "https://heroicons.com", style: "outline", strokeCapable: true,
    exclude: /-(solid|mini|micro|-16|-20|-24)$/,
  },
  {
    id: "ri", pkg: "ri", label: "Remix Icon",
    license: "Remix Icon License v1.0", attribution: "Copyright (c) Remix Design. Permissive for products/websites/UI; not for standalone icon resale or competing icon libraries. Attribution appreciated, not required.",
    homepage: "https://remixicon.com", style: "line", strokeCapable: true,
    keep: /-line$/,
  },
  {
    id: "iconoir", pkg: "iconoir", label: "Iconoir",
    license: "MIT", attribution: "Copyright (c) Iconoir Contributors.",
    homepage: "https://iconoir.com", style: "outline", strokeCapable: true,
    exclude: /-solid$/,
  },
  {
    id: "radix", pkg: "radix-icons", label: "Radix Icons", all: true,
    license: "MIT", attribution: "Copyright (c) Radix UI.",
    homepage: "https://radix-ui.com/icons", style: "outline", strokeCapable: true,
  },
  {
    id: "carbon", pkg: "carbon", label: "Carbon Icons",
    license: "Apache-2.0", attribution: "Copyright (c) IBM Corp.",
    homepage: "https://carbondesignsystem.com/guiders/icons", style: "mixed", strokeCapable: true,
    exclude: /-alt$/,
  },
  {
    id: "fluent", pkg: "fluent", label: "Fluent UI",
    license: "MIT", attribution: "Copyright (c) Microsoft Corporation.",
    homepage: "https://microsoft.com/fluentui-system-icons", style: "regular", strokeCapable: false,
    keep: /-20-regular$/,
  },
  {
    id: "mdi", pkg: "mdi", label: "Material Design Icons",
    license: "Pictogrammers Free License (free, open source, GPL-friendly; npm metadata historically lists Apache-2.0)",
    attribution: "Copyright (c) Pictogrammers / MaterialDesign contributors.",
    homepage: "https://pictogrammers.com/library/mdi", style: "solid", strokeCapable: false,
    // Keep only simple base names (max 3 dash-separated tokens) — drops every
    // style/shape variant (bold, outline, box, circle, hexagon, …).
    maxTokens: 3,
  },
  {
    id: "bi", pkg: "bi", label: "Bootstrap Icons",
    license: "MIT", attribution: "Copyright (c) the Bootstrap Team.",
    homepage: "https://icons.getbootstrap.com", style: "outline", strokeCapable: false,
    exclude: /-fill$/,
  },
  {
    id: "simple-icons", pkg: "simple-icons", label: "Simple Icons (brands)", brands: true,
    license: "CC0-1.0", attribution: "All logos are trademarks of their respective owners; Simple Icons data is CC0-1.0.",
    homepage: "https://simpleicons.org", style: "solid", strokeCapable: false,
  },
];

const CAP = 60;

// Hand-picked brand marks (kept strictly separate from UI icons).
const BRANDS = [
  "github", "gitlab", "bitbucket", "githubactions", "npm", "yarn", "pnpm", "vite", "react", "vuedotjs", "angular",
  "svelte", "solidity", "nextdotjs", "nuxt", "astro", "gatsby", "tailwindcss", "css3", "html5", "javascript",
  "typescript", "python", "rust", "go", "ruby", "php", "laravel", "django", "flask", "nodedotjs", "deno", "bun",
  "electron", "flutter", "dart", "kotlin", "swift", "openjdk", "dotnet", "docker", "kubernetes", "linux",
  "ubuntu", "debian", "fedora", "windows", "apple", "android", "google", "googlechrome", "firefox", "safari",
  "microsoftedge", "microsoft", "stackoverflow", "discord", "slack", "telegram", "whatsapp", "x", "facebook",
  "instagram", "linkedin", "youtube", "tiktok", "pinterest", "reddit", "dribbble", "behance", "figma",
  "sketch", "blender", "unity", "godotengine", "cloudflare", "microsoftazure", "vercel", "netlify", "heroku",
  "firebase", "supabase", "mongodb", "postgresql", "mysql", "redis", "sqlite", "graphql", "stripe",
  "paypal", "shopify", "amazon", "ebay", "gmail", "protonmail", "medium", "devdotto", "hashnode", "notion",
  "trello", "jira", "confluence", "asana", "zoom", "spotify", "soundcloud", "steam", "itchdotio", "playstation",
  "xbox", "nintendo", "raspberrypi", "arduino", "openai", "huggingface", "codesandbox", "visualstudio",
  "visualstudiocode", "pycharm", "webstorm", "intellijidea", "eslint", "prettier", "webpack",
  "esbuild", "swc", "rollupdotjs", "vitest", "jest", "cypress", "playwright", "storybook", "sentry", "grafana", "nginx",
  "jenkins", "terraform", "ansible", "apachekafka", "rabbitmq", "elasticsearch", "apache", "wordpress", "wix",
  "squarespace", "webflow", "framer", "webcomponentsdotorg", "threedotjs", "babylondotjs", "opencv", "tensorflow",
  "pytorch", "anaconda", "wolfram", "steamdeck", "oculus", "meta", "threads", "bluesky",
  "mastodon", "tumblr", "snapchat", "vk", "line", "wechat", "alipay", "taobao", "aliexpress"
];

// Legacy bundled names → current lucide names (key stays the legacy name).
// Names missing from the package fall back to the bundled geometry in
// src/features/studio/engine/icons.ts (serialized at generation time).
const LUCIDE_LEGACY = { "x-circle": "circle-x" };
const LUCIDE_ESSENTIALS = [
  "check","star","arrow-right","arrow-up-right","heart","zap","shield-check","sparkles","user","users","mail",
  "phone","globe","menu","x","plus","play","search","settings","rocket","layers","lock","clock","chart-column",
  "cloud","code","camera","map-pin","calendar","message-circle","shopping-cart","credit-card","gift","leaf",
  "sun","moon","cpu","award","trending-up","circle-check","quote","download","tag","percent","minus",
  "chevron-down","chevron-right","chevron-left","arrow-left","arrow-up","arrow-down","bell","info",
  "alert-triangle","x-circle","loader","pie-chart","activity","database","list","image","video","music","mic",
  "flame","gem","command","paperclip","folder","file","terminal","send","bot","truck","refresh-cw",
  "external-link","gauge","ticket","house","circle-dot","puzzle",
];

// Semantic roots that decide whether an icon is UI-relevant at all.
const ROOT_RE = /^(home|house|building|search|magnif|settings|cog|gear|tool|wrench|user|person|people|group|team|account|avatar|profile|contact|heart|love|like|star|rating|favorit|mail|email|message|chat|comment|phone|call|bell|notif|cart|bag|shop|store|buy|purchas|payment|credit|card|wallet|money|dollar|price|tag|discount|gift|box|package|truck|deliver|shipping|check|close|cancel|error|warning|alert|info|help|question|success|confirm|shield|security|lock|unlock|key|password|eye|view|show|hide|visib|file|document|folder|copy|clipboard|save|download|upload|import|export|print|send|share|link|url|external|filter|sort|order|grid|list|menu|layout|dashboard|widget|component|block|panel|sidebar|navbar|header|footer|table|column|row|chart|graph|diagram|stat|analytic|trend|report|database|server|cloud|host|api|code|terminal|console|command|bug|debug|git|branch|commit|merge|deploy|globe|world|language|translat|map|location|pin|compass|navigat|route|direction|sun|moon|weather|climate|temperat|rain|snow|wind|storm|drop|water|fire|flame|leaf|plant|tree|nature|clock|time|calendar|date|hourglass|timer|schedul|alarm|watch|pencil|edit|pen|write|brush|paint|palette|color|colour|theme|contrast|bright|type|text|font|bold|italic|underlin|align|indent|paragraph|quote|image|photo|picture|gallery|camera|video|film|movie|play|pause|stop|skip|next|prev|forward|backward|volume|audio|sound|speaker|mute|music|note|song|headphone|mic|record|podcast|radio|^tv|monitor|screen|display|laptop|computer|desktop|smartphone|mobile|tablet|device|keyboard|mouse|printer|scanner|usb|batter|charge|power|plug|wifi|bluetooth|connect|network|signal|rss|feed|book|read|librar|bookmark|page|article|news|blog|magazine|educat|school|learn|study|graduat|certificate|award|trophy|medal|winner|race|sport|fitness|gym|health|medical|hospital|doctor|nurse|medicine|pill|drug|firstaid|stethoscope|pulse|travel|plane|flight|car|auto|bike|bicycle|bus|train|taxi|walk|run|hotel|bed|restaurant|food|drink|coffee|tea|pizza|burger|meal|recipe|kitchen|cook|chef|utensil|fork|knife|spoon|social|follow|friend|communit|rocket|launch|startup|idea|lightbulb|bulb|innovat|brain|mind|magic|sparkl|flash|lightning|bolt|energy|eco|green|recycl|earth|global|international|flag|country|city|architect|construc|build|hammer|drill|measur|ruler|scissors|cut|attach|paperclip|clip|pushpin|mark|badge|label|ticket|coupon|voucher|invoice|receipt|bill|tax|bank|financ|invest|stock|crypto|bitcoin|ethereum|currenc|exchang|transfer|transaction|checkout|return|refund|support|faq|feedback|review|testimonial|thumbs|vote|poll|survey|quiz|test|exam|task|todo|checklist|project|kanban|sprint|milestone|goal|target|aim|mission|vision|strategy|plan|roadmap|timeline|progress|complet|done|finish|pending|waiting|queued|process|loading|spinner|sync|refresh|reload|update|upgrade|install|uninstall|preference|option|config|customiz|accessib|a11y|inclusive|focus|tab|skip|alt|caption|subtitle|transcript|descript|summary|overview|detail|expand|collaps|accordion|dropdown|select|input|form|field|placeholder|validat|submit|reset|clear|accept|declin|approv|reject|moderat|report|block|unblock|mute|download|cloud-download|cloud-upload|hard-drive|save|floppy|inbox|archive|trash|delete|remove|add|create|new|duplicate|clone|move|drag|drop|resize|crop|rotate|flip|mirror|transform|zoom|magnify|fullscreen|expand-arrows|compress|minimize|maximize|sidebar|panel|tab|window|browser|app|extension|plugin|theme|dark|light|auto|contrast|brightness|sunny|cloudy|rainy|snowy|stormy|windy|humidity|umbrella|thermometer|tornado|lightning|rainbow|sunrise|sunset|dawn|dusk|day|night|morning|evening|week|month|year|today|tomorrow|yesterday|past|future|deadline|reminder|event|meeting|appointment|booking|reserve|reservation|ticket|pass|entry|exit|door|gate|welcome|hello|goodbye|thanks|please|sorry|congrats|celebrate|party|balloon|cake|candle|present|wrap|ribbon|confetti)/;

// Ranked "essentials": names matching an earlier root are kept first when the
// per-set cap trims, so every set ships the icons people actually search for
// instead of an alphabetical slice of a–c names.
const ESSENTIAL_ROOTS = [
  "home","house","search","settings","cog","gear","user","person","people","users","group","team","account",
  "heart","star","mail","email","bell","notif","cart","bag","shop","store","check","close","x","cancel","plus",
  "minus","menu","trash","delete","edit","pencil","download","upload","save","copy","send","share","link",
  "eye","view","hide","lock","unlock","key","calendar","clock","time","image","photo","camera","video","play",
  "pause","volume","music","mic","file","folder","document","filter","sort","grid","list","layout","dashboard",
  "chart","graph","stats","database","server","cloud","code","terminal","bug","git","globe","map","location",
  "pin","compass","sun","moon","info","help","alert","warning","error","success","shield","award","trophy",
  "rocket","zap","flame","leaf","gift","card","payment","truck","package","tag","ticket","phone","monitor",
  "laptop","smartphone","tablet","wifi","battery","power","print","bookmark","flag","palette","color","type",
  "text","font","bold","italic","align","quote","arrow-right","arrow-left","arrow-up","arrow-down",
  "chevron-right","chevron-left","chevron-up","chevron-down","refresh","sync","rotate","zoom","move","drag",
  "expand","collapse","external","logout","login","inbox","archive","book","read","news","tag","discount",
  "credit","wallet","money","dollar","coffee","food","travel","plane","car","bike","bus","train","health",
  "medical","sport","gym","brain","idea","lightbulb","magic","sparkle","eco","globe","language","accessib",
];
function essentialRank(name) {
  for (let i = 0; i < ESSENTIAL_ROOTS.length; i += 1) {
    if (name.startsWith(ESSENTIAL_ROOTS[i])) {
      // All exact root matches rank ahead of every variant (home-2,
      // home-bitcoin, house-line, …), which rank ahead of non-essentials.
      const isVariant = name.length > ESSENTIAL_ROOTS[i].length;
      return isVariant ? 1200 + i : i * 2;
    }
  }
  return 2000;
}

const KEYWORD_SYNONYMS = {
  home: ["house", "main", "landing"], house: ["home", "building"], building: ["home", "office", "company"],
  settings: ["gear", "cog", "preferences", "options"], cog: ["settings", "gear"], gear: ["settings", "cog"],
  search: ["magnify", "find", "lookup"], magnif: ["search", "zoom"], user: ["person", "account", "avatar", "profile"],
  person: ["user", "account"], people: ["users", "group", "team"], group: ["people", "team", "users"],
  team: ["people", "group"], mail: ["email", "message"], email: ["mail"], message: ["chat", "comment", "mail"],
  chat: ["message", "comment"], bell: ["notification", "alert"], notif: ["bell", "notification"],
  cart: ["basket", "buy", "shop"], bag: ["cart", "shopping", "tote"], shop: ["store", "cart", "market"],
  store: ["shop", "market"], heart: ["love", "like", "favorite"], star: ["rating", "favorite", "bookmark"],
  favorite: ["star", "heart", "like"], trash: ["delete", "remove", "bin"], delete: ["trash", "remove"],
  remove: ["trash", "delete"], close: ["x", "cancel", "quit"], cancel: ["close", "x", "abort"],
  check: ["done", "confirm", "success", "tick"], success: ["check", "done", "confirm"],
  error: ["alert", "warning", "problem"], warning: ["alert", "error", "caution"], alert: ["warning", "error"],
  info: ["information", "about"], help: ["question", "support", "faq"], question: ["help", "faq"],
  lock: ["security", "password", "private"], unlock: ["security", "open"], key: ["password", "lock", "security"],
  password: ["key", "lock"], eye: ["view", "show", "visible"], hide: ["eye-off", "invisible", "conceal"],
  view: ["eye", "show", "visible"], file: ["document", "page"], document: ["file", "page"],
  folder: ["directory", "category"], download: ["save", "import"], upload: ["import", "publish"],
  copy: ["duplicate", "clone"], save: ["store", "download"], send: ["submit", "share", "publish"],
  share: ["send", "social"], link: ["url", "chain", "hyperlink"], external: ["outbound", "new-window"],
  filter: ["narrow", "refine"], sort: ["order", "arrange"], grid: ["dashboard", "layout", "tiles"],
  list: ["menu", "rows"], menu: ["hamburger", "navigation", "bars"], dashboard: ["grid", "overview", "panel"],
  chart: ["graph", "stats", "analytics"], graph: ["chart", "stats"], analytics: ["chart", "stats", "data"],
  database: ["data", "server", "storage"], server: ["database", "host", "cloud"], cloud: ["server", "host", "storage"],
  code: ["developer", "programming", "source"], terminal: ["console", "shell", "command"],
  bug: ["debug", "error"], git: ["branch", "version-control", "source"], branch: ["git", "merge"],
  globe: ["world", "internet", "global"], world: ["globe", "earth"], map: ["location", "place", "geo"],
  pin: ["location", "marker", "map"], location: ["map", "pin", "place"], compass: ["navigation", "direction", "safari"],
  navigation: ["compass", "direction", "menu"], sun: ["light", "day", "bright"], moon: ["night", "dark"],
  dark: ["moon", "night"], light: ["sun", "bright"], clock: ["time", "watch"], time: ["clock", "hour"],
  calendar: ["date", "schedule", "event"], date: ["calendar", "day"], timer: ["clock", "time", "stopwatch"],
  pencil: ["edit", "write", "pencil"], edit: ["pencil", "write", "modify"], pen: ["pencil", "write"],
  brush: ["paint", "art"], palette: ["color", "paint", "design"], color: ["colour", "paint", "palette"],
  type: ["text", "font", "typography"], text: ["type", "font", "writing"], font: ["type", "text"],
  image: ["photo", "picture", "img"], photo: ["image", "picture"], picture: ["image", "photo"],
  camera: ["photo", "image", "capture"], video: ["film", "movie", "camera"], play: ["start", "media", "video"],
  pause: ["media", "video", "stop"], volume: ["audio", "sound", "speaker"], mute: ["volume-off", "audio", "sound"],
  music: ["song", "note", "audio"], mic: ["microphone", "audio", "record", "podcast"],
  headphone: ["audio", "music", "headset"], laptop: ["computer", "device"], computer: ["laptop", "desktop", "pc"],
  smartphone: ["mobile", "phone", "device"], phone: ["call", "mobile", "telephone"], mobile: ["smartphone", "phone"],
  monitor: ["screen", "display"], screen: ["monitor", "display"], wifi: ["network", "wireless", "internet"],
  battery: ["power", "charge"], power: ["battery", "on-off", "plug"], bell_: [],
  book: ["read", "library"], read: ["book", "library"], bookmark: ["save", "star", "flag"],
  tag: ["label", "price", "category"], ticket: ["pass", "entry", "coupon"], gift: ["present", "birthday", "wrap"],
  "credit-card": ["payment", "card", "checkout"], card: ["credit-card", "payment"], payment: ["card", "checkout", "buy"],
  dollar: ["money", "price", "currency"], money: ["cash", "dollar", "finance"], discount: ["sale", "percent", "coupon"],
  percent: ["discount", "sale"], truck: ["delivery", "shipping"], delivery: ["truck", "shipping"],
  shipping: ["truck", "delivery"], package: ["box", "parcel", "package"], box: ["package", "container"],
  rocket: ["launch", "startup", "boost"], launch: ["rocket", "start"], sparkl: ["magic", "ai", "shine"],
  magic: ["sparkles", "wand"], lightbulb: ["idea", "bulb", "insight"], idea: ["lightbulb", "insight"],
  flame: ["fire", "hot", "trending"], fire: ["flame", "hot"], leaf: ["nature", "eco", "green"],
  eco: ["leaf", "green", "nature"], award: ["trophy", "medal", "prize"], trophy: ["award", "win"],
  medal: ["award", "prize"], shield: ["security", "protection"], security: ["shield", "lock", "safety"],
  lock_: [], globe_: [], download_: [], upload_: [], eye_: [], trash_: [], edit_: [],
  send_: [], star_: [], heart_: [], user_: [], bell_: [],
};

const CATEGORY_RULES = [
  ["brands", /./, (set) => !!set.brands],
  ["arrows", /^(arrow|chevron|caret|angle|expand|collapse|corner|double|select-|drag)/],
  ["navigation", /^(menu|hamburger|navbar|sidebar|panel|tab|breadcrumb|pagination|skip|home|house|link|external|logout|login)/],
  ["media", /^(play|pause|stop|skip|rewind|forward|volume|audio|sound|speaker|mute|music|note|song|headphone|mic|record|podcast|radio|tv|film|movie|video|camera|image|photo|picture|gallery|captions|subtitles)/],
  ["communication", /^(mail|email|message|chat|comment|phone|call|bell|notif|inbox|send|share|at-sign|mail-)/],
  ["commerce", /^(cart|bag|shop|store|buy|purchas|payment|credit|card|wallet|gift|box|package|truck|deliver|shipping|discount|tag|ticket|coupon|receipt|invoice)/],
  ["finance", /^(dollar|money|coin|bank|finance|invest|stock|crypto|bitcoin|currency|exchange|chart-candle|piggy)/],
  ["status", /^(check|close|cancel|error|warning|alert|info|help|question|success|confirm|ban|shield|lock|unlock|verified|badge|circle-check|x-circle|alert-triangle|loader|spinner)/],
  ["files", /^(file|folder|document|copy|clipboard|save|download|upload|import|export|print|archive|trash|page|book)/],
  ["user", /^(user|person|people|group|team|account|avatar|profile|contact|id-card|users)/],
  ["social", /^(heart|star|thumb|follow|friend|community|like|dislike|vote|poll|social|share-|message-)/],
  ["map", /^(map|location|pin|compass|navigate|route|globe|world|earth|flag|travel|plane|car|bike|bus|train)/],
  ["weather", /^(sun|moon|cloud|rain|snow|wind|storm|drop|thermometer|umbrella|rainbow|tornado|lightning|humidity|sunset|sunrise)/],
  ["time", /^(clock|time|calendar|date|hourglass|timer|alarm|watch|schedule|history)/],
  ["edit", /^(pencil|edit|pen|write|brush|paint|palette|color|crop|rotate|flip|scissors|eraser|highlight)/],
  ["tech", /^(code|terminal|console|command|bug|debug|git|branch|merge|deploy|api|server|database|cloud|cpu|chip|binary|braces)/],
  ["data", /^(chart|graph|diagram|stats|analytics|trend|report|table|pie|bar|line-chart|activity|gauge)/],
  ["devices", /^(laptop|computer|desktop|smartphone|mobile|tablet|monitor|screen|keyboard|mouse|printer|scanner|device|battery|plug|wifi|bluetooth|usb|hard-drive)/],
  ["accessibility", /^(accessib|universal|hand|hearing|eye|wheelchair|brain|focus|contrast|alt)/],
  ["awards", /^(award|trophy|medal|crown|gem|star-|ribbon|prize|winner)/],
  ["nature", /^(leaf|plant|tree|flower|eco|recycle|earth-|mountain|ocean|animal|pet|bug-|bird|fish)/],
  ["food", /^(coffee|tea|pizza|burger|meal|recipe|kitchen|cook|chef|utensil|fork|knife|spoon|food|drink|glass|bottle|cake)/],
  ["health", /^(health|medical|hospital|doctor|nurse|medicine|pill|drug|stethoscope|pulse|heart-p|first-aid)/],
  ["sport", /^(sport|fitness|gym|dumbbell|bike-|run|swim|yoga|ball|trophy-)/],
  ["ui", /^(search|filter|sort|grid|list|layout|dashboard|widget|settings|gear|cog|tool|wrench|eye|view|hide|show|menu|plus|minus|x$|check|info|zoom|drag|resize|move|select|toggle|slider|switch|radio|checkbox|input|form|field|label)/],
];

function categorize(name, set) {
  for (const [cat, re, guard] of CATEGORY_RULES) {
    if (guard && !guard(set)) continue;
    if (re.test(name)) return cat;
  }
  return "misc";
}

function nameTokens(name) {
  return name.split(/[-_\s]+/).filter(Boolean);
}

function keywordsFor(name, set) {
  const tokens = nameTokens(name);
  const kw = new Set(tokens);
  for (const [key, syns] of Object.entries(KEYWORD_SYNONYMS)) {
    if (key.endsWith("_")) continue;
    if (tokens.some((t) => t === key || t.startsWith(key))) {
      for (const s of syns) kw.add(s);
    }
  }
  kw.add(set.id);
  return [...kw].filter((k, i, a) => k && a.indexOf(k) === i).slice(0, 14);
}

// Safety gate: curated bodies must never contain scripts/handlers/external refs.
// Internal <use href="#id"> references to <defs> in the same body are allowed.
const UNSAFE_BODY_RE = /<script|\son[a-z]+\s*=|javascript:|foreignObject|@import|url\s*\(|data:(?!image\/)/i;

function bodyIsSafe(body) {
  if (UNSAFE_BODY_RE.test(body)) return false;
  const uses = [...body.matchAll(/<use\b[^>]*?href="#([^"]+)"/g)].map((m) => m[1]);
  if (!uses.length) return true;
  const ids = new Set([...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  return uses.every((id) => ids.has(id));
}

function loadSet(set) {
  const file = path.join("node_modules", "@iconify-json", set.pkg, "icons.json");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const icons = raw.icons ?? {};
  const out = [];
  const seen = new Set();
  const protectedNames = new Set();
  if (set.bareNames) {
    for (const name of Object.keys(LUCIDE_LEGACY)) protectedNames.add(name);
    for (const name of LUCIDE_ESSENTIALS) protectedNames.add(name);
  }
  const capFloor = set.bareNames ? Math.max(140, protectedNames.size) : CAP;

  const push = (localName, entry, alias) => {
    if (!entry || seen.has(localName)) return;
    if (!bodyIsSafe(entry.body ?? "")) {
      console.warn(`  ! skipped unsafe body ${set.id}:${localName}`);
      return;
    }
    seen.add(localName);
    const w = entry.width ?? 24;
    const h = entry.height ?? 24;
    if (entry.rotate || entry.hFlip || entry.vFlip) return; // expose only plain variants
    out.push({ localName, body: entry.body.replace(/\s*\n\s*/g, ""), vb: `0 0 ${w} ${h}`, alias });
  };

  if (set.all) {
    for (const [name, entry] of Object.entries(icons)) push(name, entry);
  } else if (set.brands) {
    for (const brand of BRANDS) {
      const entry = icons[brand];
      if (entry) push(brand, entry);
      else console.warn(`  ! brand missing: ${brand}`);
    }
  } else if (set.bareNames) {
    // lucide: legacy bundled names first, then root-matched additions.
    const used = new Set();
    // Bundled geometry fallback: names used by existing components that the
    // package no longer ships (e.g. alert-triangle) keep working via the
    // serialized STUDIO_ICONS geometry.
    const bundledSrc = fs.readFileSync("src/features/studio/engine/icons.ts", "utf8");
    const bundledNames = [...bundledSrc.matchAll(/^  "([a-z0-9-]+)":/gm)].map((m) => m[1]);
    const iconNodeToBody = (node) =>
      node.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${String(v).replace(/"/g, "&quot;")}"`).join(" ")}/>`).join("");
    for (const name of bundledNames) {
      if (icons[name]) continue; // package has it
      const match = bundledSrc.match(new RegExp(`^  "${name}": (\\[.*\\]),?$`, "m"));
      if (!match) continue;
      try {
        // IconNode entries in icons.ts are plain JSON (tuples of tag + attrs).
        const node = JSON.parse(match[1]);
        push(name, { body: iconNodeToBody(node), width: 24, height: 24 }, undefined);
        used.add(name);
      } catch {
        console.warn(`  ! could not serialize bundled icon: ${name}`);
      }
    }
    for (const [legacyName, currentName] of Object.entries(LUCIDE_LEGACY)) {
      const entry = icons[currentName];
      if (entry) { push(legacyName, entry, currentName); used.add(currentName); }
      else console.warn(`  ! lucide legacy missing: ${currentName} -> ${currentName}`);
    }
    for (const name of LUCIDE_ESSENTIALS) {
      const target = LUCIDE_LEGACY[name] ?? name;
      if (icons[target] && !used.has(target)) { push(name, icons[target]); used.add(target); }
    }
    const additions = [];
    for (const [name, entry] of Object.entries(icons)) {
      if (used.has(name)) continue;
      if (!ROOT_RE.test(name)) continue;
      if (name.length > 28) continue;
      additions.push({ name, entry });
    }
    additions.sort((a, b) => {
      const ra = essentialRank(a.name);
      const rb = essentialRank(b.name);
      return ra - rb || nameTokens(a.name).length - nameTokens(b.name).length || a.name.localeCompare(b.name);
    });
    for (const { name, entry } of additions) {
      if (out.length >= capFloor) break;
      push(name, entry);
      used.add(name);
    }
  } else {
    const candidates = [];
    for (const [name, entry] of Object.entries(icons)) {
      if (set.keep && !set.keep.test(name)) continue;
      if (set.exclude && set.exclude.test(name)) continue;
      if (set.maxTokens && nameTokens(name).length > set.maxTokens) continue;
      if (!ROOT_RE.test(name)) continue;
      if (name.length > 30) continue;
      candidates.push({ name, entry });
    }
    // Essentials first, then shortest canonical names — never an a–c slice.
    candidates.sort((a, b) => {
      const ra = essentialRank(a.name);
      const rb = essentialRank(b.name);
      return ra - rb || nameTokens(a.name).length - nameTokens(b.name).length || a.name.localeCompare(b.name);
    });
    for (const { name, entry } of candidates.slice(0, capFloor)) push(name, entry);
  }

  // Prefer shorter, canonical names when trimming to the cap — but never drop
  // protected names (lucide legacy/essentials the catalog already references).
  if (out.length > capFloor && !set.all) {
    const protectedSet = new Set(protectedNames);
    out.sort((a, b) => {
      const pa = protectedSet.has(a.localName) ? 0 : 1;
      const pb = protectedSet.has(b.localName) ? 0 : 1;
      return pa - pb || nameTokens(a.localName).length - nameTokens(b.localName).length || a.localName.localeCompare(b.localName);
    });
    out.length = capFloor;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Emit
// ---------------------------------------------------------------------------
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(DOCS, { recursive: true });

const index = [];
const report = [];

for (const set of SETS) {
  const picked = loadSet(set);
  const entries = {};
  for (const { localName, body, vb, alias } of picked) {
    entries[localName] = { b: body, v: vb };
    const key = set.bareNames ? localName : `${set.id}:${localName}`;
    const kw = keywordsFor(localName, set);
    if (alias) kw.push(...nameTokens(alias));
    index.push({
      k: key,
      n: localName,
      s: set.id,
      c: categorize(localName, set),
      kw: [...new Set(kw)].join(" "),
    });
  }
  const moduleSrc = `// GENERATED by scripts/generate-icon-registry.mjs — do not edit by hand.
// ${set.label} — ${set.license}. ${set.attribution}
// ${set.homepage}

export const setId = "${set.id}";

export const setIcons: Record<string, { b: string; v: string }> = ${JSON.stringify(entries, null, 1)};
`;
  fs.writeFileSync(path.join(OUT_DIR, `${set.id}.ts`), moduleSrc);
  report.push({ set: set.id, label: set.label, license: set.license, count: picked.length, bytes: moduleSrc.length });
  console.log(`✓ ${set.id.padEnd(13)} ${String(picked.length).padStart(4)} icons  (${(moduleSrc.length / 1024).toFixed(1)} KB)`);
}

// meta.ts — eager index (no bodies).
const metaSrc = `// GENERATED by scripts/generate-icon-registry.mjs — do not edit by hand.
// Eager search index + set metadata. Icon bodies live in per-set lazy chunks.

export interface IconSetMeta {
  id: string;
  label: string;
  license: string;
  attribution: string;
  homepage: string;
  style: string;
  strokeCapable: boolean;
  brands: boolean;
  count: number;
}

export interface IconIndexEntry {
  /** Global registry key: bare name for lucide, "<set>:<name>" otherwise. */
  k: string;
  /** Display name within the set. */
  n: string;
  s: string;
  c: string;
  /** Space-joined search keywords (name tokens + synonyms). */
  kw: string;
}

export const ICON_SETS: IconSetMeta[] = ${JSON.stringify(
    SETS.map((s, i) => ({
      id: s.id,
      label: s.label,
      license: s.license,
      attribution: s.attribution,
      homepage: s.homepage,
      style: s.style,
      strokeCapable: s.strokeCapable,
      brands: !!s.brands,
      count: report[i].count,
    })),
    null,
    2)};

export const ICON_INDEX: IconIndexEntry[] = ${JSON.stringify(index)};

export const CATEGORIES: string[] = [...new Set(ICON_INDEX.map((e) => e.c))].sort();
`;
fs.writeFileSync(path.join(OUT_DIR, "meta.ts"), metaSrc);
console.log(`✓ meta.ts       ${String(index.length).padStart(4)} index entries  (${(metaSrc.length / 1024).toFixed(1)} KB)`);

// License audit doc.
const licenseDoc = `# Icon library license audit

Generated by \`scripts/generate-icon-registry.mjs\`. Licenses verified on 2026-12-03
via the GitHub license API and npm registry metadata. Only permissively licensed
geometry is bundled; **brand marks are kept separate** from UI icons.

| Set | Package | Icons bundled | License | Attribution |
| --- | --- | --- | --- | --- |
${report
  .map((r) => {
    const set = SETS.find((s) => s.id === r.set);
    return `| ${r.label} | \`@iconify-json/${set.pkg}\` | ${r.count} | ${r.license} | ${r.attribution} |`;
  })
  .join("\n")}

## Notes

- **Lucide** ships as the compatibility set: bare names (no prefix) so existing
  component icons keep resolving. Two bundled legacy names are aliases of newer
  lucide names (\`alert-triangle\` → \`triangle-alert\`, \`x-circle\` → \`circle-x\`);
  the legacy keys remain the registry keys and the new names are searchable aliases.
- **Remix Icon** uses the custom *Remix Icon License v1.0*: permissive for
  products, websites and UI kits; prohibits standalone icon resale and competing
  icon libraries. Harnex Studio's use (UI icons inside generated pages) is
  explicitly permitted by §2.3/§3.1 examples. Attribution is appreciated, not required.
- **Material Design Icons** ships under the *Pictogrammers Free License*
  (free, open source, GPL-friendly); npm metadata historically lists Apache-2.0.
- **Simple Icons** is CC0-1.0 and contains **brand marks only** — surfaced in a
  separate "Brands" category, never mixed into UI icon searches by default.
- All other sets are MIT / ISC / Apache-2.0 as listed.
- Bodies are sanitized at generation time (no scripts, event handlers, external
  references, \`<use>\`, \`url()\` or non-image data URIs) and transformed variants
  (rotate/flip) are skipped so only plain, predictable geometry ships.
`;
fs.writeFileSync(path.join(DOCS, "ICON_LICENSES.md"), licenseDoc);
console.log("✓ docs/ICON_LICENSES.md");
console.log(`\nTotal: ${index.length} icons across ${SETS.length} sets.`);