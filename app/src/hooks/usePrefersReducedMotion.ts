import { useSyncExternalStore } from "react";

import {
  isMotionReduced,
  readReduceMotionAttribute,
  REDUCE_MOTION_ATTRIBUTE,
} from "@/utils/reduceMotion";

/** The media query the OS "reduce motion" / "animation effects off" setting drives. */
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** Resolve the query, or `null` where `matchMedia` is unavailable (SSR, old jsdom). */
function getMediaQueryList(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia(REDUCED_MOTION_QUERY);
}

function subscribeToMedia(onChange: () => void): () => void {
  const mql = getMediaQueryList();
  if (!mql) return () => {};
  // `addEventListener` on MediaQueryList is the modern API; older WebKit only
  // exposes the deprecated `addListener`, so fall back to it.
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }
  mql.addListener(onChange);
  return () => mql.removeListener(onChange);
}

/** Watch the in-app override on `<html>` (Settings ▸ Accessibility, #6550). */
function subscribeToOverride(onChange: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {};
  }
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [REDUCE_MOTION_ATTRIBUTE],
  });
  return () => observer.disconnect();
}

function subscribe(onChange: () => void): () => void {
  const unsubscribeMedia = subscribeToMedia(onChange);
  const unsubscribeOverride = subscribeToOverride(onChange);
  return () => {
    unsubscribeMedia();
    unsubscribeOverride();
  };
}

function getSnapshot(): boolean {
  return isMotionReduced(readReduceMotionAttribute(), systemPrefersReducedMotion());
}

/** Whether the operating system asks to reduce motion, ignoring the in-app choice. */
export function systemPrefersReducedMotion(): boolean {
  return getMediaQueryList()?.matches ?? false;
}

/** The OS "reduce motion" preference alone, live (for the Accessibility hint). */
export function useSystemPrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeToMedia, systemPrefersReducedMotion, () => false);
}

/**
 * Whether motion is reduced: the Settings ▸ Accessibility ▸ Reduce motion
 * choice when it is On or Off (#6550), otherwise the OS preference
 * (`prefers-reduced-motion: reduce`). Live — re-renders when either flips.
 *
 * Under reduced motion essential progress spinners (`.motion-essential-spinner`)
 * render as a **static** icon (animations.css, #4039), so a spinner alone no
 * longer signals "in progress". Components use this hook to put a steady text
 * label (e.g. "Connecting…", "Working…") next to such a spinner where full
 * motion would otherwise rely on the rotation alone.
 */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
