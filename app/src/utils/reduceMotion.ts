import type { AppSettings } from "@/types/connection";
import type { ReduceMotion } from "@/types/generated/ReduceMotion";

/** The in-app "Reduce motion" choice (#6550); `system` follows the OS. */
export type ReduceMotionChoice = ReduceMotion;

/** The choices in display order. */
export const REDUCE_MOTION_CHOICES: readonly ReduceMotionChoice[] = ["system", "on", "off"];

/** The default choice: follow the operating system. */
export const DEFAULT_REDUCE_MOTION: ReduceMotionChoice = "system";

/**
 * The attribute on `<html>` that carries an explicit choice. The build rewrites
 * every `prefers-reduced-motion` CSS block to answer to it
 * (`scripts/internal/reduced-motion-override-postcss.mjs`), and
 * `usePrefersReducedMotion` reads it, so CSS and script agree.
 */
export const REDUCE_MOTION_ATTRIBUTE = "data-reduce-motion";

/** The effective choice stored in `settings` (an unknown value follows the OS). */
export function resolveReduceMotion(
  settings: Pick<AppSettings, "reduceMotion">
): ReduceMotionChoice {
  const value = settings.reduceMotion;
  return value === "on" || value === "off" ? value : DEFAULT_REDUCE_MOTION;
}

/** Whether motion is reduced for `choice`, given what the OS asks for. */
export function isMotionReduced(
  choice: ReduceMotionChoice,
  systemPrefersReduced: boolean
): boolean {
  if (choice === "on") return true;
  if (choice === "off") return false;
  return systemPrefersReduced;
}

/** Put `choice` on `<html>`; "Follow system" removes the attribute. */
export function applyReduceMotionAttribute(
  choice: ReduceMotionChoice,
  root: HTMLElement = document.documentElement
): void {
  if (choice === DEFAULT_REDUCE_MOTION) {
    root.removeAttribute(REDUCE_MOTION_ATTRIBUTE);
  } else {
    root.setAttribute(REDUCE_MOTION_ATTRIBUTE, choice);
  }
}

/** The explicit choice currently on `<html>`, or `system` when none is set. */
export function readReduceMotionAttribute(
  root: HTMLElement | null = typeof document === "undefined" ? null : document.documentElement
): ReduceMotionChoice {
  const value = root?.getAttribute(REDUCE_MOTION_ATTRIBUTE);
  return value === "on" || value === "off" ? value : DEFAULT_REDUCE_MOTION;
}

/** The media query the OS "reduce motion" / "animation effects off" setting drives. */
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Whether motion is reduced right now: the in-app choice on `<html>` when it is
 * On or Off, otherwise the OS preference. The non-hook twin of
 * `usePrefersReducedMotion`, for one-off decisions such as a scroll.
 */
export function isMotionReducedNow(): boolean {
  const systemPrefersReduced =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? (window.matchMedia(REDUCED_MOTION_QUERY)?.matches ?? false)
      : false;
  return isMotionReduced(readReduceMotionAttribute(), systemPrefersReduced);
}

/**
 * Scroll `el` into view, animated only when motion is not reduced (#9026).
 * An explicit `behavior: "smooth"` in script overrides the CSS
 * `scroll-behavior: auto` guard, so every script scroll goes through here
 * (a guard test bans a raw smooth scroll elsewhere). Tolerates an element
 * without `scrollIntoView` (jsdom).
 */
export function scrollIntoViewRespectingMotion(
  el: Element,
  options: Omit<ScrollIntoViewOptions, "behavior"> = {}
): void {
  el.scrollIntoView?.({ ...options, behavior: isMotionReducedNow() ? "auto" : "smooth" });
}
