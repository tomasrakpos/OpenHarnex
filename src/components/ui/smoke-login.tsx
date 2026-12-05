/**
 * Sign-up / Google login screen featuring the frameless 3D Frosted Glass Logo3D
 * and the cinematic 3D-glow whiteout -> smooth white cover transition.
 */
"use client";

import React, { Suspense, useEffect, useRef, useState, type CSSProperties } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { LoaderCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { SoftBoundary } from "@/components/ui/soft-boundary";
import { loadLogo3D } from "@/lib/preload";

const LazyLogo3D = React.lazy(loadLogo3D);

export type SmokeLoginStage = "idle" | "glowing" | "covering" | "covered";

export type SmokeLoginProps = {
  /** Call supabase.auth.signInWithOAuth({ provider: "google" }) here. */
  onGoogleSignIn?: () => void | Promise<void>;
  /** Optional controlled stage so the parent Back button can observe & reset the white cover. */
  stage?: SmokeLoginStage;
  onStageChange?: (stage: SmokeLoginStage) => void;
  logoSrc?: string;
  className?: string;
};

const TEXT = {
  fa: {
    title: "خوش اومدی",
    subtitle: "با حساب گوگلت وارد شو تا ادامه بدیم.",
    note: "ثبت‌نام فقط با گوگل ممکنه. اینجوری هر حساب مال یه آدم واقعیه و کسی با ایمیل‌های الکی چندتا حساب نمی‌سازه.",
    button: "ادامه با Google",
  },
  en: {
    title: "Welcome",
    subtitle: "Sign in with your Google account to get going.",
    note: "Sign-up is Google-only, so every account belongs to a real person and nobody can spin up a pile of throwaway emails.",
    button: "Continue with Google",
  },
};

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const VARS = {
  "--bg": "#0a0911",
  "--paper": "#0f0e19",
  "--sheet": "#181629",
  "--ink": "#ecebf6",
  "--muted": "#9390ad",
  "--line": "#272443",
  "--accent": "var(--accent-from)",
  "--accent-deep": "var(--accent-to)",
} as CSSProperties;

const GRAIN =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.8' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 .5 0 0 0 0 .5 0 0 0 0 .5 0 0 0 .6 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")";

export const GLOW_TO_COVER_DELAY_MS = 1080;
export const WHITE_COVER_FADE_MS = 580;
export const WHITE_COVER_HOLD_MS = 2200;

export function SmokeLogin({
  onGoogleSignIn = () => wait(1400),
  stage: controlledStage,
  onStageChange,
  className,
}: SmokeLoginProps) {
  const [internalStage, setInternalStage] = useState<SmokeLoginStage>("idle");
  const stage = controlledStage ?? internalStage;
  const setStage = (next: SmokeLoginStage) => {
    if (controlledStage === undefined) setInternalStage(next);
    onStageChange?.(next);
  };

  const reduce = useReducedMotion();
  const timersRef = useRef<number[]>([]);
  const runIdRef = useRef(0);

  const clearSequenceTimers = () => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  };

  // Cancel any in-flight timers if parent resets `stage` back to "idle" (e.g. Back button) or unmounts.
  useEffect(() => {
    if (stage === "idle") {
      runIdRef.current += 1;
      clearSequenceTimers();
    }
  }, [stage]);

  useEffect(() => {
    return () => {
      runIdRef.current += 1;
      clearSequenceTimers();
    };
  }, []);

  const fa =
    typeof document !== "undefined" &&
    document.documentElement.lang.startsWith("fa");
  const t = fa ? TEXT.fa : TEXT.en;

  const isActive = stage !== "idle";
  const showWhiteCover = stage === "covering" || stage === "covered";

  const google = () => {
    if (isActive) return;
    const currentRun = ++runIdRef.current;
    clearSequenceTimers();

    if (reduce) {
      setStage("covering");
      const coveredTimer = window.setTimeout(() => {
        if (runIdRef.current !== currentRun) return;
        setStage("covered");
      }, 220);
      const doneTimer = window.setTimeout(async () => {
        if (runIdRef.current !== currentRun) return;
        try {
          await onGoogleSignIn();
        } catch {
          if (runIdRef.current === currentRun) setStage("idle");
        }
      }, 220 + WHITE_COVER_HOLD_MS);
      timersRef.current.push(coveredTimer, doneTimer);
      return;
    }

    // 1. Surge the 3D logo's HDR bloom & radial light halo until the screen floods white
    setStage("glowing");

    // 2. Once the 3D glow reaches peak whiteout, smoothly glide the pure white cover in
    const coverTimer = window.setTimeout(() => {
      if (runIdRef.current !== currentRun) return;
      setStage("covering");
    }, GLOW_TO_COVER_DELAY_MS);

    // 3. Mark fully covered so the 3D canvas behind the white cover pauses cleanly
    const settledTimer = window.setTimeout(() => {
      if (runIdRef.current !== currentRun) return;
      setStage("covered");
    }, GLOW_TO_COVER_DELAY_MS + WHITE_COVER_FADE_MS);

    // 4. Hold on the calm white cover for ~2.2s, then complete sign-up / sign-in
    const authTimer = window.setTimeout(async () => {
      if (runIdRef.current !== currentRun) return;
      try {
        await onGoogleSignIn();
      } catch {
        if (runIdRef.current === currentRun) setStage("idle");
      }
    }, GLOW_TO_COVER_DELAY_MS + WHITE_COVER_FADE_MS + WHITE_COVER_HOLD_MS);

    timersRef.current.push(coverTimer, settledTimer, authTimer);
  };

  const rise = (i: number) => ({
    initial: reduce ? { opacity: 0 } : { opacity: 0, y: 10, filter: "blur(10px)" },
    animate: { opacity: 1, y: 0, filter: "blur(0px)" },
    transition: {
      duration: 0.75,
      delay: 0.1 + i * 0.07,
      ease: [0.22, 1, 0.36, 1] as const,
    },
  });

  return (
    <>
      <div
        dir="ltr"
        style={VARS}
        className={cn(
          "relative grid min-h-dvh w-full grid-cols-[minmax(0,1fr)] grid-rows-[minmax(285px,49dvh)_auto] items-center overflow-hidden bg-[var(--bg)] p-4 text-[var(--ink)] lg:grid-cols-[1.08fr_1fr] lg:grid-rows-1 lg:gap-4 lg:p-6",
          className,
        )}
      >
        {/* Full-bleed unclipped 3D frosted glass sculpture & viewport-wide light diffusion */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: reduce ? 0.2 : 0.65, ease: [0.22, 1, 0.36, 1] }}
          className="absolute inset-0 z-0 h-full w-full"
        >
          <SoftBoundary fallback={<div className="size-full" />}>
            <Suspense fallback={<div className="size-full" />}>
              <LazyLogo3D
                fullBleedAuthLayout
                autoRotate={!reduce}
                autoRotateSpeed={9}
                glowIntensity={0.85}
                glowSurge={isActive}
                paused={stage === "covered"}
                frostiness={0.245}
                thickness={1.28}
                backgroundColor="#0a0911"
                enableZoom={false}
              />
            </Suspense>
          </SoftBoundary>
        </motion.div>

        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-[1] opacity-40"
          style={{ backgroundImage: GRAIN, mixBlendMode: "soft-light" }}
        />

        {/* Spacer slot for the full-bleed 3D sculpture (top half on mobile, left column on desktop) */}
        <div aria-hidden className="pointer-events-none relative z-[2] h-full w-full" />

        {/* Right / Bottom: Google sign-in */}
        <section className="pointer-events-none relative z-[2] flex items-center justify-center px-5 pb-14 pt-2 sm:px-10 sm:pb-16 sm:pt-4 lg:py-16">
          <div
            dir={fa ? "rtl" : "ltr"}
            className="pointer-events-auto w-full max-w-[380px] text-start"
          >
            <motion.h1
              {...rise(0)}
              className={cn(
                "text-[32px] font-semibold leading-tight sm:text-[34px]",
                !fa && "tracking-[-0.04em]",
              )}
            >
              {t.title}
            </motion.h1>
            <motion.p
              {...rise(1)}
              className="mt-3 text-[15px] leading-7 text-[var(--muted)]"
            >
              {t.subtitle}
            </motion.p>

            <motion.div {...rise(2)} className="mt-7 sm:mt-8">
              <Button
                type="button"
                onClick={google}
                disabled={isActive}
                size="lg"
                className="h-12 w-full gap-3 rounded-[14px] px-4 text-[15px] focus-visible:outline-[var(--accent-ring)]"
              >
                {isActive ? (
                  <LoaderCircle className="size-[18px] animate-spin" />
                ) : (
                  <>
                    <span className="grid size-6 place-items-center rounded-full bg-white">
                      <GoogleIcon className="size-[14px]" />
                    </span>
                    {t.button}
                  </>
                )}
              </Button>
            </motion.div>
          </div>
        </section>
      </div>

      {/* Radial 3D-logo glow bloom: starts tight on the 3D sculpture and expands until its pure-white core swallows the entire viewport */}
      <motion.div
        aria-hidden="true"
        data-slot="logo-glow-bloom"
        initial={false}
        animate={
          isActive
            ? { opacity: [0, 0.92, 1], scale: [0.16, 1.35, 4.8] }
            : { opacity: 0, scale: 0.16 }
        }
        transition={
          isActive
            ? {
                duration: reduce ? 0.2 : 1.28,
                times: [0, 0.42, 1],
                ease: [0.28, 0, 0.18, 1],
              }
            : { duration: 0.4, ease: [0.22, 1, 0.36, 1] }
        }
        className="pointer-events-none fixed inset-0 z-[25] origin-[50%_28.5%] will-change-transform lg:origin-[28.5%_50%] bg-[radial-gradient(circle_at_50%_28.5%,#ffffff_0%,#ffffff_24%,rgba(255,248,255,0.86)_40%,rgba(238,224,255,0.34)_58%,rgba(255,255,255,0)_76%)] lg:bg-[radial-gradient(circle_at_28.5%_50%,#ffffff_0%,#ffffff_24%,rgba(255,248,255,0.86)_40%,rgba(238,224,255,0.34)_58%,rgba(255,255,255,0)_76%)]"
      />

      {/* Smooth pure-white cover that settles over everything EXCEPT the z-40 Back button */}
      <motion.div
        aria-hidden={!showWhiteCover}
        data-slot="google-auth-white-cover"
        initial={false}
        animate={{ opacity: showWhiteCover ? 1 : 0 }}
        transition={{
          duration: showWhiteCover ? (reduce ? 0.2 : WHITE_COVER_FADE_MS / 1000) : 0.38,
          ease: [0.22, 1, 0.36, 1],
        }}
        className={cn(
          "fixed inset-0 z-30 bg-white",
          showWhiteCover ? "pointer-events-auto" : "pointer-events-none",
        )}
      >
        {showWhiteCover ? <GoogleAccountChooserSkeleton rtl={fa} reduce={Boolean(reduce)} /> : null}
      </motion.div>
    </>
  );
}

/** Number of placeholder account rows in the chooser skeleton. */
export const GOOGLE_CHOOSER_SKELETON_ROWS = 8;

// Varied bar widths (px) so rows look like real names / emails, like Google's own skeleton.
const ROW_BARS: ReadonlyArray<readonly [number, number]> = [
  [86, 158],
  [104, 158],
  [96, 151],
  [79, 151],
  [79, 144],
  [84, 143],
  [86, 141],
  [92, 152],
];

/**
 * Light-gray skeleton of Google's "Choose an account" window (Chrome custom-tab look),
 * shown on the white cover while the Google sign-in hands off. The real close (X)
 * button is rendered by the parent (`auth-close-button`, z-40) over the X slot here.
 */
export function GoogleAccountChooserSkeleton({ rtl, reduce }: { rtl: boolean; reduce: boolean }) {
  const appear = (i: number) => ({
    initial: { opacity: 0, y: reduce ? 0 : 6 },
    animate: { opacity: 1, y: 0 },
    transition: {
      duration: reduce ? 0.15 : 0.42,
      delay: reduce ? 0 : 0.08 + i * 0.045,
      ease: [0.22, 1, 0.36, 1] as const,
    },
  });

  return (
    <div
      dir={rtl ? "rtl" : "ltr"}
      data-slot="google-account-chooser-skeleton"
      role="status"
      aria-live="polite"
      aria-label={rtl ? "در حال باز کردن انتخاب حساب گوگل" : "Opening Google account chooser"}
      className="flex h-full w-full flex-col overflow-hidden bg-white"
    >
      {/* Browser-tab bar: X slot (start) · URL pill · overflow menu (end) */}
      <motion.div
        {...appear(0)}
        className="flex h-[57px] shrink-0 items-center gap-3 border-b border-[#dadce0] bg-[#f6f7fb] px-3"
      >
        <span aria-hidden className="size-9 shrink-0" />
        <span aria-hidden className="hx-gskel hx-gskel-soft h-[37px] min-w-0 flex-1 rounded-full" />
        <span aria-hidden className="flex size-9 shrink-0 flex-col items-center justify-center gap-[3px]">
          <span className="size-[4px] rounded-full bg-[#3c4043]" />
          <span className="size-[4px] rounded-full bg-[#3c4043]" />
          <span className="size-[4px] rounded-full bg-[#3c4043]" />
        </span>
      </motion.div>

      {/* "Sign in with Google" header row */}
      <motion.div
        {...appear(1)}
        className="flex h-12 shrink-0 items-center gap-3 border-b border-[#dadce0] px-3.5"
      >
        <span aria-hidden className="grid size-[26px] shrink-0 place-items-center">
          <GoogleIcon className="size-[24px] opacity-25 grayscale" />
        </span>
        <span aria-hidden className="hx-gskel h-3 w-[136px] rounded-full" />
      </motion.div>

      <div className="mx-auto flex w-full max-w-[560px] min-h-0 flex-1 flex-col">
        {/* Title + subtitle */}
        <motion.div {...appear(2)} className="flex shrink-0 flex-col items-center px-6 pb-9 pt-[58px]">
          <span aria-hidden className="hx-gskel h-[33px] w-[250px] max-w-[72%] rounded-[10px]" />
          <span aria-hidden className="hx-gskel hx-gskel-soft mt-4 h-4 w-[312px] max-w-[90%] rounded-full" />
        </motion.div>

        {/* Account rows */}
        <ul aria-hidden className="min-h-0 flex-1 overflow-hidden px-6">
          {ROW_BARS.slice(0, GOOGLE_CHOOSER_SKELETON_ROWS).map(([top, bottom], i) => (
            <motion.li
              key={i}
              {...appear(3 + i)}
              data-slot="google-chooser-skeleton-row"
              className="flex h-[66px] items-center gap-2.5 border-b border-[#e3e3e8] last:border-b-0"
            >
              <span className="hx-gskel size-[34px] shrink-0 rounded-full" />
              <span className="flex min-w-0 flex-col items-start gap-2.5">
                <span className="hx-gskel h-[13px] rounded-full" style={{ width: top }} />
                <span className="hx-gskel hx-gskel-soft h-[11px] max-w-[60vw] rounded-full" style={{ width: bottom }} />
              </span>
            </motion.li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className}>
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}
