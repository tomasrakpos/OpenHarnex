// Opens AI-generated project HTML in a new browser tab WITHOUT giving it the
// app's origin.
//
// A plain `blob:` URL created by the app inherits the app's origin, so any
// script in the generated page (including one planted by a prompt injection)
// could read localStorage — where the Supabase session/refresh token lives —
// and IndexedDB (chat history), or call same-origin APIs as the user.
//
// Instead, the new tab gets a tiny script-free wrapper page whose only content
// is a full-viewport <iframe sandbox="allow-scripts …"> WITHOUT
// allow-same-origin. The generated site runs at an opaque origin: it works
// (scripts, forms, modals, popups) but cannot touch app storage or cookies.

const SANDBOX = "allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock allow-downloads";

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Builds the isolating wrapper document (exported for tests). */
export function buildIsolatedPreviewDocument(html: string, title = "Preview"): string {
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapeText(title.slice(0, 120))}</title>`,
    "<style>html,body{margin:0;height:100%;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style>",
    "</head><body>",
    `<iframe title="${escapeAttribute(title.slice(0, 120))}" sandbox="${SANDBOX}" referrerpolicy="no-referrer" srcdoc="${escapeAttribute(html)}"></iframe>`,
    "</body></html>",
  ].join("");
}

/** Opens `html` in a new tab inside an opaque-origin sandbox. */
export function openIsolatedPreview(html: string, title?: string): void {
  if (!html) return;
  const blob = new Blob([buildIsolatedPreviewDocument(html, title)], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener,noreferrer");
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
