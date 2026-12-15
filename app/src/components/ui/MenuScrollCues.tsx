import React, { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { ICON_SIZE } from "./iconSize";

/**
 * Scroll cues for a menu surface that is taller than the room it has (#6660).
 *
 * A menu's height is capped to the space Radix found for it, so on a small
 * window it scrolls — and an overlay scrollbar does not show that it does.
 * {@link MenuScrollCues} wraps the menu's rows with a sticky chevron strip at
 * each edge; a strip shows only while rows are hidden past that edge, and a
 * press on it scrolls the menu one page that way. The strips are decorative
 * for assistive tech (`aria-hidden`): keyboard navigation already scrolls the
 * highlighted row into view.
 */

/** Which edges of the scroll container have rows hidden past them. */
interface Overflow {
  up: boolean;
  down: boolean;
}

/** Reads whether `el` has content scrolled out of view above / below. */
function measureOverflow(el: HTMLElement): Overflow {
  return {
    up: el.scrollTop > 1,
    down: el.scrollTop + el.clientHeight < el.scrollHeight - 1,
  };
}

/** Props for {@link MenuScrollCues}. */
export interface MenuScrollCuesProps {
  children?: React.ReactNode;
}

/**
 * Renders `children` between an "up" and a "down" cue. Must be the direct
 * child of the scrolling menu surface: it watches its parent element.
 */
export function MenuScrollCues({ children }: MenuScrollCuesProps): React.ReactElement {
  const upRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState<Overflow>({ up: false, down: false });

  useLayoutEffect(() => {
    const scroller = upRef.current?.parentElement;
    if (!scroller) return;
    const update = () => {
      const next = measureOverflow(scroller);
      setOverflow((prev) => (prev.up === next.up && prev.down === next.down ? prev : next));
    };
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    // The cap arrives after Radix measures the surface, and rows can change.
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    resize?.observe(scroller);
    for (const child of Array.from(scroller.children)) resize?.observe(child);
    return () => {
      scroller.removeEventListener("scroll", update);
      resize?.disconnect();
    };
  }, []);

  /** Scrolls the menu one page (less a row of overlap) toward `dir`. */
  const page = (dir: -1 | 1) => (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const scroller = upRef.current?.parentElement;
    if (!scroller) return;
    const step = Math.max(scroller.clientHeight - 48, 24);
    scroller.scrollBy({ top: dir * step });
  };

  return (
    <>
      <div
        ref={upRef}
        className="ui-menu__scroll-cue ui-menu__scroll-cue--up"
        data-scroll-cue="up"
        hidden={!overflow.up}
        aria-hidden="true"
        onPointerDown={page(-1)}
      >
        <ChevronUp size={ICON_SIZE.sm} />
      </div>
      {children}
      <div
        className="ui-menu__scroll-cue ui-menu__scroll-cue--down"
        data-scroll-cue="down"
        hidden={!overflow.down}
        aria-hidden="true"
        onPointerDown={page(1)}
      >
        <ChevronDown size={ICON_SIZE.sm} />
      </div>
    </>
  );
}
