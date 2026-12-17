import { useRef, type RefObject } from "react";
import { PaneNotice, type PaneNoticeProps } from "@/components/ui";
import { useTopNoticeInset } from "./topNoticeInset";

/** Props of {@link TerminalPaneNotice}: the shared notice's, with an optional object ref. */
export type TerminalPaneNoticeProps = Omit<PaneNoticeProps, "rootRef"> & {
  /** The notice's root, for a caller that also needs it (the reconnect strip). */
  rootRef?: RefObject<HTMLDivElement>;
};

/**
 * The shared {@link PaneNotice} pinned to the top of a terminal slot (#8040).
 * It publishes its height as the slot's top-notice inset, so the terminal is
 * pushed down below it (no output line is covered) and the search bar opens
 * under it (#5823). Every terminal notice renders through this: the session-end
 * strip, the view-mode banner, the reconnect strip and the advisory strips.
 */
export function TerminalPaneNotice({ rootRef, ...props }: TerminalPaneNoticeProps) {
  const ownRef = useRef<HTMLDivElement>(null);
  const ref = rootRef ?? ownRef;
  useTopNoticeInset(ref);
  return <PaneNotice {...props} rootRef={ref} />;
}
