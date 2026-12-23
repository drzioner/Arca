"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { IconCheck } from "@tabler/icons-react";
import { m, easeOutQuart, useReducedMotion } from "@/lib/motion";
import { useFinishTransition } from "@/lib/finish-transition-state";

const BLOOM_DELAY_S = 0.3; // lets the finish step fade and its check pulse first
const BLOOM_S = 0.85;
const NAVIGATE_MS = 1200; // the screen is fully ember by now, so Home can load underneath
const EASE_BLOOM = [0.7, 0, 0.2, 1] as const;

/** Distance from (x, y) to the farthest viewport corner: a circle that big covers the screen. */
function coverRadius(x: number, y: number) {
  return Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
}

function Rise({ delay, className, children }: { delay: number; className?: string; children: React.ReactNode }) {
  return (
    <m.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, delay, ease: easeOutQuart }}
      className={className}
    >
      {children}
    </m.div>
  );
}

// Mounted once in the root layout (see FinishTransitionProvider for why). The finish
// step's ember check blooms over the whole screen and says welcome, then a full page
// navigation loads "/" with the app's complete message set — a client-side push kept the
// wizard-only messages from the public /register layout.
export function FinishTransitionOverlay() {
  const t = useTranslations("onboarding.finishing");
  const tApp = useTranslations("onboarding");
  const reduceMotion = useReducedMotion();
  const { active, options } = useFinishTransition();

  useEffect(() => {
    if (!active) return;
    const navigateTimer = setTimeout(() => {
      window.location.assign("/");
    }, NAVIGATE_MS);
    return () => clearTimeout(navigateTimer);
  }, [active]);

  if (!active || !options) return null;

  const app = tApp("appName");
  const { name, summary } = options;
  const x = options.origin?.x ?? window.innerWidth / 2;
  const y = options.origin?.y ?? window.innerHeight / 2;
  const r = options.origin?.r ?? 0;
  const items = summary
    ? [
        summary.imported > 0 ? t("transactions", { count: summary.imported }) : null,
        t("plan", summary.strategy),
        summary.bills > 0 ? t("bills", { count: summary.bills }) : null,
      ].filter((item): item is string => item !== null)
    : [];

  return (
    <m.div
      role="status"
      className="fixed inset-0 z-[200] flex items-center justify-center overflow-hidden bg-clear-ember px-6 font-clear text-clear-ember-ink"
      initial={reduceMotion ? { opacity: 0 } : { clipPath: `circle(${r}px at ${x}px ${y}px)` }}
      animate={reduceMotion ? { opacity: 1 } : { clipPath: `circle(${coverRadius(x, y)}px at ${x}px ${y}px)` }}
      transition={reduceMotion ? { duration: 0.4 } : { duration: BLOOM_S, delay: BLOOM_DELAY_S, ease: EASE_BLOOM }}
    >
      <m.div className="flex flex-col items-center text-center">
        <Rise delay={0.55}>
          <span aria-hidden className="inline-flex size-[72px] items-center justify-center rounded-full border-[3px] border-clear-ember-ink sm:size-[88px]">
            <IconCheck size={40} stroke={2.6} />
          </span>
        </Rise>
        <Rise delay={0.7}>
          <h2 className="m-0 mt-7 text-[40px] leading-none font-extrabold tracking-[-0.04em] sm:text-[56px] lg:text-[72px]">
            {name ? t("welcome", { app, name }) : t("welcomeNoName", { app })}
          </h2>
        </Rise>
        <Rise delay={0.85}>
          <p className="m-0 mt-4 text-base font-semibold sm:text-lg">{t("ready")}</p>
        </Rise>
        {items.length > 0 && (
          <ul className="m-0 mt-10 flex list-none flex-col items-start gap-3 p-0 sm:flex-row sm:items-center sm:gap-7">
            {items.map((item, i) => (
              <m.li
                key={item}
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, delay: 1.05 + i * 0.25, ease: easeOutQuart }}
                className="inline-flex items-center gap-2.5 text-[15px] font-bold"
              >
                <span aria-hidden className="inline-flex size-[26px] shrink-0 items-center justify-center rounded-full bg-clear-ember-ink text-clear-ember">
                  <IconCheck size={14} stroke={3} />
                </span>
                {item}
              </m.li>
            ))}
          </ul>
        )}
      </m.div>
    </m.div>
  );
}
