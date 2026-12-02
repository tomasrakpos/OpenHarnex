// Live two-stage status shown in the assistant message header while a reply
// streams: «در حال فکر کردن…» → the concrete action → fades out on finish.
//
// Zero layout shift: the slot is shared with the timestamp, which always keeps
// its place in the layout (invisible while streaming). The status is drawn on
// top of that slot (absolutely positioned, truncated), so neither the text
// swap nor the final fade-out can move the message body or its task cards.

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import * as React from "react";
import { TextShimmer } from "@/components/ui/text-shimmer";
import type { StatusPhase } from "@/lib/liveStatus";
import { cn } from "@/lib/utils";

const EASE = [0.22, 1, 0.36, 1] as const;

export function MessageStatusSlot({
  phase,
  status,
  time,
}: {
  phase: StatusPhase;
  status: string;
  time: React.ReactNode;
}) {
  const reduce = useReducedMotion();
  const active = phase !== "idle";
  const fade = reduce ? { duration: 0 } : { duration: 0.24, ease: EASE };

  return (
    <span
      className="relative inline-flex min-w-[4.5rem] flex-1 items-center self-stretch"
      data-slot="message-status"
      data-status-phase={phase}
    >
      <motion.span
        className="whitespace-nowrap text-[10.5px] text-[var(--faint)]"
        initial={false}
        animate={{ opacity: active ? 0 : 1 }}
        transition={fade}
        aria-hidden={active || undefined}
      >
        {time}
      </motion.span>
      <AnimatePresence>
        {active ? (
          <motion.span
            key="live-status"
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute inset-0 flex min-w-0 items-center gap-1.5"
            initial={reduce ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={fade}
          >
            <span className={cn("status-pulse-dot", phase === "thinking" && "is-thinking")} aria-hidden="true" />
            <span className="relative h-full min-w-0 flex-1">
              <AnimatePresence initial={false}>
                <motion.span
                  key={status}
                  data-status-text=""
                  className="absolute inset-0 flex min-w-0 items-center"
                  initial={reduce ? false : { opacity: 0, y: 3, filter: "blur(3px)" }}
                  animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                  exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: -3, filter: "blur(3px)" }}
                  transition={fade}
                  dir="auto"
                >
                  <span className="block min-w-0 truncate text-[12px] font-medium tracking-[0.01em]">
                    <TextShimmer>{status}</TextShimmer>
                  </span>
                </motion.span>
              </AnimatePresence>
            </span>
          </motion.span>
        ) : null}
      </AnimatePresence>
    </span>
  );
}
