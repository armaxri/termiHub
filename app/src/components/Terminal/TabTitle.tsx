import { useLayoutEffect, useRef, useState } from "react";
import { useCloseEllipsisGap } from "@/hooks/useCloseEllipsisGap";
import { hasDottedNumber } from "@/utils/networkToolTabTitle";
import { rectToLayoutScale, toLayoutPx } from "@/utils/interfaceZoom";
import { textMeasurer } from "@/utils/textMeasure";
import {
  TAB_STRIP_MIN_TABS,
  fitTabTitle,
  splitTabCounter,
  splitTabTitle,
  type TabTitleParts,
} from "@/utils/tabTitleTruncation";

/** Props for {@link TabTitle}. */
export interface TabTitleProps {
  /**
   * The title shown (already disambiguated). A duplicate counter (` (2)`) is
   * shown whole in a slot of its own, outside the box the name is cut to fit
   * (#6736), so twin tabs keep the same head.
   */
  title: string;
  /** The tab's id, for test hooks. */
  tabId: string;
  /**
   * The other tabs' titles in the panel: the shortest tail that tells this
   * one apart is what a narrow tab keeps (#6403 review). Joined with "\n".
   */
  otherTitles?: string;
  /**
   * Called with the narrowest the whole tab may get so the title's lead and
   * shortest tail still show (#6403), in CSS pixels; `0` when unknown. The
   * counter is not in it: `reserve` is the counter's width (#6736), which the
   * tab adds to its minimum and maximum, `0` without a counter.
   */
  onFloorChange: (floor: number, reserve: number) => void;
}

/** The other tabs' names, without their duplicate counters (#6736). */
function otherNames(otherTitles: string): string[] {
  return otherTitles ? otherTitles.split("\n").map((t) => splitTabCounter(t).name) : [];
}

/** What an elided head shows (#6410): its start is shared by every other tab. */
const ELLIPSIS = "\u2026";

/** Whether two splits are the same. */
function sameParts(a: TabTitleParts, b: TabTitleParts): boolean {
  return (
    a.head === b.head &&
    a.tail === b.tail &&
    !a.elided === !b.elided &&
    (a.dropped ?? "") === (b.dropped ?? "")
  );
}

/**
 * A tab's middle-truncated title (#5827): a head that ellipsizes and a tail
 * that stays whole. The head has priority (#6403): the split is re-fitted to
 * the room the tab has, so a narrow tab reads `Production…4` — a tail that
 * does not fit gives way a word at a time and is dropped before the head's
 * first word — and the tab is asked to stay wide enough for that much. A
 * start every other tab shares is dropped instead (#6410): `…central 8`.
 */
export function TabTitle({ title: shown, tabId, otherTitles = "", onFloorChange }: TabTitleProps) {
  const { name: title, counter } = splitTabCounter(shown);
  const titleRef = useRef<HTMLSpanElement | null>(null);
  const counterRef = useRef<HTMLSpanElement | null>(null);
  const headRef = useRef<HTMLSpanElement | null>(null);
  const [fitted, setParts] = useState(() => splitTabTitle(title));
  // Until the new title is fitted (before paint), a renamed tab splits it plainly.
  const parts =
    (fitted.dropped ?? "") + fitted.head + fitted.tail === title ? fitted : splitTabTitle(title);
  const closeGap = useCloseEllipsisGap(`${parts.head}|${parts.tail}`);
  const floorRef = useRef(onFloorChange);
  floorRef.current = onFloorChange;

  useLayoutEffect(() => {
    const titleEl = titleRef.current;
    if (!titleEl) return;
    let lastFloor = -1;
    let lastReserve = -1;
    const fit = () => {
      const head = headRef.current;
      const tab = titleEl.parentElement;
      if (!head || !tab) return;
      // Rects are viewport px; the strip's width and the text measurer are
      // layout px, which the interface zoom scales (#8738).
      const scale = rectToLayoutScale();
      const box = toLayoutPx(titleEl.getBoundingClientRect(), scale);
      // The counter's own slot (#6736): the name is cut to the room beside it,
      // and the tab is that much wider than its twin.
      const counterWidth = toLayoutPx(
        counterRef.current?.getBoundingClientRect().width ?? 0,
        scale
      );
      const reserve = counterWidth > 0 ? Math.ceil(counterWidth) : 0;
      // The room from the title's start, up to the counter (or the title's end).
      const available =
        box.right - toLayoutPx(head.getBoundingClientRect().left, scale) - counterWidth;
      // Twins compare names alone, so both cut the name the same way (#6736).
      const others = otherNames(otherTitles);
      // Everything in the tab besides the title text and the counter: icons,
      // padding, close.
      const chrome =
        toLayoutPx(tab.getBoundingClientRect().width, scale) - available - counterWidth;
      // A full strip should still hold a few whole tabs (#6403 review).
      // A pinned tab (#7073) sits outside the scroller: it measures the strip.
      const strip =
        tab.closest<HTMLElement>(".tab-bar__scroller, .tab-bar__tablist")?.clientWidth ?? 0;
      // Less 2px: the floor below is rounded up and padded by a pixel.
      const cap = strip > 0 ? Math.floor(strip / TAB_STRIP_MIN_TABS) - chrome - 2 : undefined;
      // One measurer per fit: its widths come from a cached canvas, no reflow (#6584).
      const measure = textMeasurer(titleEl);
      const result = fitTabTitle(title, available, measure, others, cap);
      setParts((prev) => (sameParts(prev, result.parts) ? prev : result.parts));
      // A pixel of slack: the browser's text widths round differently.
      const floor = result.floor > 0 ? Math.ceil(chrome + result.floor + 1) : 0;
      if (floor !== lastFloor || reserve !== lastReserve) {
        lastFloor = floor;
        lastReserve = reserve;
        floorRef.current(floor, reserve);
      }
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(titleEl);
    document.fonts?.addEventListener?.("loadingdone", fit);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener?.("loadingdone", fit);
    };
  }, [title, counter, otherTitles]);

  return (
    <span
      className={hasDottedNumber(title) ? "tab__title tab__title--figures" : "tab__title"}
      ref={titleRef}
    >
      <span className="tab__title-head" ref={headRef} data-testid={`tab-title-head-${tabId}`}>
        {/* Words every other tab shares (#8470): "…", then what tells it apart. */}
        {parts.dropped && (
          <>
            <span aria-hidden="true" data-testid={`tab-title-dropped-${tabId}`}>
              {ELLIPSIS}
            </span>
            <span className="sr-only">{parts.dropped}</span>
          </>
        )}
        {parts.elided ? (
          <>
            {/* The dropped start stays in the tab's accessible name. */}
            <span aria-hidden="true">{ELLIPSIS}</span>
            <span className="sr-only">{parts.head}</span>
          </>
        ) : (
          parts.head
        )}
      </span>
      {parts.tail && (
        <span
          className="tab__title-tail"
          data-cut="word"
          ref={closeGap}
          data-testid={`tab-title-tail-${tabId}`}
        >
          {parts.tail}
        </span>
      )}
      {/* The counter's own slot (#6736): never cut, and left out of the
          room the name is fitted to. */}
      {counter && (
        <span
          className="tab__title-counter"
          ref={counterRef}
          data-testid={`tab-title-counter-${tabId}`}
        >
          {counter}
        </span>
      )}
    </span>
  );
}
