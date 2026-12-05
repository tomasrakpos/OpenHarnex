import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import * as React from "react";

const EASE_OUT = [0.22, 1, 0.36, 1] as const;

interface PanelProps {
  children: React.ReactNode;
  className?: string;
  quick: boolean;
}

/**
 * One open/close cycle. It lives inside AnimatePresence, so its `settled` state starts over every time the
 * collapse opens and cannot leak into the next cycle.
 */
function CollapsePanel({ children, className, quick }: PanelProps) {
  const reduced = useReducedMotion();
  // `quick` only clips while it moves: once it has settled, focus rings and shadows of the inputs inside are
  // no longer cut off at the edge. (`calm`, used by the Providers cards, keeps its original constant clipping.)
  const [settled, setSettled] = React.useState(false);
  const heightSeconds = quick ? 0.2 : 0.34;
  const opacitySeconds = quick ? 0.15 : 0.24;
  return (
    <motion.div
      initial={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
      animate={reduced ? { opacity: 1 } : { height: "auto", opacity: 1 }}
      exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
      transition={
        reduced
          ? { duration: 0.12 }
          : {
              height: { duration: heightSeconds, ease: EASE_OUT },
              opacity: { duration: opacitySeconds, ease: EASE_OUT },
            }
      }
      onAnimationStart={quick ? () => setSettled(false) : undefined}
      onAnimationComplete={quick ? () => setSettled(true) : undefined}
      style={{ overflow: quick && settled ? "visible" : "hidden" }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

/**
 * Grows and shrinks its content instead of popping it in and out.
 *
 * `calm` is the pace of the Providers page cards. `quick` is for small disclosures (a file-tree folder, a console
 * strip, an icon picker) where 0.34 s would feel sluggish. With reduced motion either one is a short fade, no
 * movement.
 */
export function SmoothCollapse({
  open,
  children,
  className,
  speed = "calm",
}: {
  open: boolean;
  children?: React.ReactNode;
  className?: string;
  speed?: "calm" | "quick";
}) {
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <CollapsePanel key="collapse" className={className} quick={speed === "quick"}>
          {children}
        </CollapsePanel>
      ) : null}
    </AnimatePresence>
  );
}
