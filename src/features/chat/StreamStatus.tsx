// Live two-stage status shown directly UNDER the model name while a reply
// streams: «در حال فکر کردن…» → the concrete action → fades out on finish.
//
// No layout shift while streaming: the status row has a fixed height, and the
// text morph (Thinking → action → next action) happens inside it with the
// lines absolutely stacked, so swapping the label never moves the message
// body or its task cards. When the reply finishes, the row fades out and then
// collapses smoothly (no jump).

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { TextShimmer } from "@/components/ui/text-shimmer";
import type { StatusPhase } from "@/lib/liveStatus";
import { cn } from "@/lib/utils";

const EASE = [0.22, 1, 0.36, 1] as const;
const ROW_HEIGHT = 22;

export function MessageStatusSlot({ phase, status }: { phase: StatusPhase; status: string }) {
  const reduce = useReducedMotion();
  const active = phase !== "idle" && Boolean(status);
  const fade = reduce ? { duration: 0 } : { duration: 0.24, ease: EASE };

  return (
    <div data-slot="message-status" data-status-phase={phase} dir="ltr">
      <AnimatePresence initial={false}>
        {active ? (
          <motion.div
            key="live-status"
            role="status"
            aria-live="polite"
            className="relative mb-1.5 flex items-center gap-1.5 overflow-hidden"
            initial={reduce ? false : { opacity: 0, height: ROW_HEIGHT }}
            animate={{ opacity: 1, height: ROW_HEIGHT }}
            exit={
              reduce
                ? { opacity: 0, height: 0, marginBottom: 0, transition: { duration: 0 } }
                : {
                    opacity: 0,
                    height: 0,
                    marginBottom: 0,
                    transition: {
                      opacity: { duration: 0.2, ease: EASE },
                      height: { duration: 0.26, delay: 0.16, ease: EASE },
                      marginBottom: { duration: 0.26, delay: 0.16, ease: EASE },
                    },
                  }
            }
            transition={fade}
          >
            <span className={cn("status-pulse-dot", phase === "thinking" && "is-thinking")} aria-hidden="true" />
            <span className="relative h-full min-w-0 flex-1">
              <AnimatePresence initial={false}>
                <motion.span
                  key={status}
                  data-status-text=""
                  dir="ltr"
                  className="absolute inset-0 flex min-w-0 items-center justify-start"
                  initial={reduce ? false : { opacity: 0, y: 3, filter: "blur(3px)" }}
                  animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                  exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: -3, filter: "blur(3px)" }}
                  transition={fade}
                >
                  <span
                    dir="auto"
                    className="block min-w-0 truncate text-[12.5px] font-medium tracking-[0.01em]"
                  >
                    <TextShimmer>{status}</TextShimmer>
                  </span>
                </motion.span>
              </AnimatePresence>
            </span>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
