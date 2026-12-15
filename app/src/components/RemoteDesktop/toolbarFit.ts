import { useLayoutEffect, useState, type RefObject } from "react";
import { useElementWidth } from "@/hooks/useElementWidth";

/**
 * How far the remote-desktop toolbar has squeezed itself to fit its tab
 * (#6938). Each step keeps everything of the steps before it:
 *
 * 1. hide the resolution (the status bar shows it too);
 * 2. the keyboard hint's short form ("⌘ = Win" for "⌘ = Windows key"), and the
 *    scale button without its label;
 * 3. Ctrl+Alt+Del, Send Windows key, scaling and fullscreen move into the "…" menu;
 * 4. the host badge shows only its icon (the tab title names the connection,
 *    and the name stays in the badge's tooltip);
 * 5. the monitor selector moves into the menu too;
 * 6. the hint drops its ⌘ note (it stays in the hint's tooltip).
 *
 * Every control keeps its accessible name in each form.
 */
export interface ToolbarFit {
  hideResolution: boolean;
  compactHint: boolean;
  iconOnlyScale: boolean;
  overflowActions: boolean;
  overflowMonitor: boolean;
  dropCommandNote: boolean;
  hostIconOnly: boolean;
}

/** The last squeeze step. */
export const MAX_FIT_LEVEL = 6;

/** The toolbar layout at a squeeze level (0 = everything inline and labelled). */
export function toolbarFitAt(level: number): ToolbarFit {
  return {
    hideResolution: level >= 1,
    compactHint: level >= 2,
    iconOnlyScale: level >= 2,
    overflowActions: level >= 3,
    hostIconOnly: level >= 4,
    overflowMonitor: level >= 5,
    dropCommandNote: level >= 6,
  };
}

/** Whether an element's content is wider than the element shows. */
function overflows(el: HTMLElement): boolean {
  return el.scrollWidth > el.clientWidth;
}

/**
 * The squeeze level at which the toolbar fits its surface (#6938).
 *
 * The toolbar is capped at its surface's width and clips what does not fit;
 * after each render this compares its content width with its box and, while
 * the content overflows, steps one level further. Whenever `contentKey` (what
 * the toolbar shows) or the surface's width changes, it starts over from the
 * full layout, so a wider tab gets the labels back. The steps run in layout
 * effects, before the browser paints, so a squeezed state never shows.
 * Without a layout engine (jsdom) nothing overflows and the level stays 0.
 *
 * @param toolbarRef the toolbar element; its parent is the measured surface
 * @param contentKey changes whenever the toolbar's content changes
 */
export function useToolbarFit(
  toolbarRef: RefObject<HTMLElement | null>,
  contentKey: string
): number {
  const [observeSurface, surfaceWidth] = useElementWidth<HTMLElement>();
  useLayoutEffect(() => {
    observeSurface(toolbarRef.current?.parentElement ?? null);
    return () => observeSurface(null);
  }, [observeSurface, toolbarRef]);

  const key = `${contentKey}|${surfaceWidth ?? ""}`;
  const [fit, setFit] = useState({ key, level: 0 });
  const level = fit.key === key ? fit.level : 0;

  useLayoutEffect(() => {
    const el = toolbarRef.current;
    const next = el && level < MAX_FIT_LEVEL && overflows(el) ? level + 1 : level;
    if (fit.key !== key || fit.level !== next) setFit({ key, level: next });
  }, [fit, key, level, toolbarRef]);

  return level;
}
