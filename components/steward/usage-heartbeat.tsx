"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

/** Dispatched by the conversation while Steward is replying (detail: boolean). */
export const STEWARD_BUSY_EVENT = "mjg:steward-busy";

const BEAT_MS = 30_000;
const IDLE_MS = 2 * 60_000;

// steward.michaeljgauthier.com serves the same pages without the /steward prefix.
const areaFor = (path: string | null) =>
  /^(\/steward)?\/blueprint(\/|$)/.test(path ?? "") ? "blueprint" : /^(\/steward)?\/more(\/|$)/.test(path ?? "") ? "more" : "chat";

/**
 * Measures time in Steward. Sends which area is open and nothing else, and only
 * while the tab is visible and the member did something in the last two minutes
 * (or Steward is replying).
 */
export function UsageHeartbeat() {
  const area = areaFor(usePathname());
  const areaRef = useRef(area);

  useEffect(() => {
    let lastActive = Date.now();
    let lastBeat = 0;
    let busy = false;

    const engaged = () => document.visibilityState === "visible" && (busy || Date.now() - lastActive < IDLE_MS);
    const beat = () => {
      lastBeat = Date.now();
      void fetch("/api/steward/heartbeat", { method: "POST", body: JSON.stringify({ area: areaRef.current }), keepalive: true }).catch(() => {});
    };
    const onActivity = () => {
      const wasIdle = !engaged();
      lastActive = Date.now();
      // Back after a break: restart the clock now instead of up to 30s later.
      if (wasIdle && engaged() && Date.now() - lastBeat > BEAT_MS) beat();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") onActivity();
      // Leaving: count the seconds since the last signal.
      else if ((busy || Date.now() - lastActive < IDLE_MS) && Date.now() - lastBeat < BEAT_MS * 1.5) beat();
    };
    const onBusy = (e: Event) => {
      busy = (e as CustomEvent<boolean>).detail === true;
      // Reading a long reply counts from when it finishes.
      if (!busy) lastActive = Date.now();
    };
    const onArea = () => { if (engaged()) beat(); };

    beat();
    const timer = window.setInterval(() => { if (engaged()) beat(); }, BEAT_MS);
    const activity = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
    for (const name of activity) window.addEventListener(name, onActivity, { passive: true });
    // Scrolling happens inside the page's own panel, so listen in the capture phase.
    document.addEventListener("scroll", onActivity, { passive: true, capture: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(STEWARD_BUSY_EVENT, onBusy);
    window.addEventListener("mjg:steward-area", onArea);
    return () => {
      window.clearInterval(timer);
      for (const name of activity) window.removeEventListener(name, onActivity);
      document.removeEventListener("scroll", onActivity, { capture: true });
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(STEWARD_BUSY_EVENT, onBusy);
      window.removeEventListener("mjg:steward-area", onArea);
    };
  }, []);

  // On a move between areas, close out the old one before starting the new.
  useEffect(() => {
    if (areaRef.current === area) return;
    window.dispatchEvent(new Event("mjg:steward-area"));
    areaRef.current = area;
  }, [area]);

  return null;
}
