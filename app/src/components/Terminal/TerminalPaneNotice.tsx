import { useEffect, useRef, useState, type RefObject } from "react";
import { PaneNotice, type PaneNoticeProps } from "@/components/ui";
import { clock, type TimerHandle } from "@/utils/clock";
import { useTopNoticeInset } from "./topNoticeInset";
import { INPUT_DROPPED_EVENT } from "./inputDroppedEvent";

/** How long the attention pulse shows after a key was not sent (#9117). */
const INPUT_DROPPED_ATTENTION_MS = 1000;

/** Props of {@link TerminalPaneNotice}: the shared notice's; the wrapper owns its root and pulse. */
export type TerminalPaneNoticeProps = Omit<PaneNoticeProps, "rootRef" | "attention"> & {
  /** Called when a key or paste into this slot's terminal was not sent (#9117). */
  onInputDropped?: () => void;
};

/**
 * The shared {@link PaneNotice} pinned to the top of a terminal slot (#8040).
 * It publishes its height as the slot's top-notice inset, so the terminal is
 * pushed down below it (no output line is covered) and the search bar opens
 * under it (#5823). Every terminal notice renders through this: the session-end
 * strip, the view-mode banner, the reconnect strip and the advisory strips.
 *
 * A key or paste the slot's terminal did not send (input paused, #9117) pulses
 * whichever notice is up, so typing never silently goes nowhere.
 */
export function TerminalPaneNotice({ onInputDropped, ...props }: TerminalPaneNoticeProps) {
  const ref = useRef<HTMLDivElement>(null);
  useTopNoticeInset(ref);
  const attention = useInputDroppedAttention(ref, onInputDropped);
  return <PaneNotice {...props} rootRef={ref} attention={attention} />;
}

/**
 * Whether the attention pulse shows: for {@link INPUT_DROPPED_ATTENTION_MS}
 * after the slot holding `ref` reported a key it did not send.
 */
function useInputDroppedAttention(
  ref: RefObject<HTMLDivElement | null>,
  onInputDropped: (() => void) | undefined
): boolean {
  const [attention, setAttention] = useState(false);
  const onDroppedRef = useRef(onInputDropped);
  onDroppedRef.current = onInputDropped;
  useEffect(() => {
    const notice = ref.current;
    const slot = notice?.closest(".terminal-container") ?? notice?.parentElement;
    if (!slot) return;
    let timer: TimerHandle | null = null;
    const onDropped = () => {
      onDroppedRef.current?.();
      setAttention(true);
      if (timer !== null) clock.clearTimeout(timer);
      timer = clock.setTimeout(() => setAttention(false), INPUT_DROPPED_ATTENTION_MS);
    };
    slot.addEventListener(INPUT_DROPPED_EVENT, onDropped);
    return () => {
      slot.removeEventListener(INPUT_DROPPED_EVENT, onDropped);
      if (timer !== null) clock.clearTimeout(timer);
    };
  }, [ref]);
  return attention;
}
