import * as React from "react";

/**
 * Height (px) of whatever covers the bottom of the layout viewport — on phones, the on-screen keyboard.
 *
 * Modern mobile browsers keep the layout viewport still when the keyboard opens and only shrink the
 * *visual* viewport, so a bottom-anchored box (the AI chat) would sit behind the keyboard. While `active`
 * this tracks `visualViewport` so the box can lift itself above it. It is 0 on desktops, in browsers that
 * resize the layout viewport instead, and whenever `active` is false.
 */
export function useKeyboardInset(active: boolean): number {
  const [inset, setInset] = React.useState(0);
  React.useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!active || !vv) {
      setInset(0);
      return;
    }
    const update = () => setInset(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)));
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      setInset(0);
    };
  }, [active]);
  return inset;
}
