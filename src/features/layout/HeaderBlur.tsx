// layout feature: HeaderBlur; change its UI/flow here and keep related state/API calls in sync.
import * as React from "react";

/**
 * Progressive blur under the transparent header (6 stacked backdrop-filter bands).
 *
 * Each `<i>` is a full-height backdrop-filter layer masked to a shorter band
 * (`--e` = edge height, `--b` = blur radius): stronger blur reaches least far
 * down, weaker blur reaches the full region, so scrolled content dissolves
 * progressively the closer it gets to the top edge while header controls above
 * stay completely sharp and clickable.
 */
export function HeaderBlur({ className }: { className?: string }) {
  return (
    <div
      className={className ? `header-blur ${className}` : "header-blur"}
      data-slot="header-progressive-blur"
      aria-hidden="true"
    >
      <i style={{ "--b": "1.5px", "--s": "78%", "--e": "100%" } as React.CSSProperties} />
      <i style={{ "--b": "3px", "--s": "66%", "--e": "88%" } as React.CSSProperties} />
      <i style={{ "--b": "6px", "--s": "54%", "--e": "76%" } as React.CSSProperties} />
      <i style={{ "--b": "10px", "--s": "44%", "--e": "66%" } as React.CSSProperties} />
      <i style={{ "--b": "16px", "--s": "34%", "--e": "56%" } as React.CSSProperties} />
      <i style={{ "--b": "24px", "--s": "22%", "--e": "44%" } as React.CSSProperties} />
    </div>
  );
}

