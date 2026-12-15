import React, { useEffect, useState } from "react";
import { onAnnouncement } from "@/services/announcer";
import { clock } from "@/utils/clock";
import "./ui.css";

/**
 * Delay between clearing a region and writing the next message into it, so a
 * screen reader sees a change even when the same text is announced again.
 */
const WRITE_DELAY_MS = 50;
/** How long a message stays in its region before it is cleared again. */
const CLEAR_AFTER_MS = 10_000;

/** Props for the {@link Announcer}. */
export interface AnnouncerProps {
  /** Prefix for the two regions' test ids (`-polite`, `-assertive`). */
  "data-testid"?: string;
}

interface RegionText {
  polite: string;
  assertive: string;
}

/**
 * The app-level announcer (#6595): one visually hidden polite region and one
 * assertive region, mounted once in `App.tsx`, that speak what the
 * `announce()` service sends (`app/src/services/announcer.ts`). Both regions are
 * mounted empty and written later, because many screen readers ignore a live
 * region inserted together with its text. It shows nothing and never toasts.
 */
export function Announcer({
  "data-testid": dataTestId = "app-announcer",
}: AnnouncerProps): React.ReactElement {
  const [text, setText] = useState<RegionText>({ polite: "", assertive: "" });

  useEffect(() => {
    const timers: ReturnType<typeof clock.setTimeout>[] = [];
    const unsubscribe = onAnnouncement(({ message, politeness }) => {
      // Clear, then write: a changed region is what gets spoken. Only the
      // region the message is for is touched, so a polite update never cuts
      // off an assertive one still being read.
      setText((t) => ({ ...t, [politeness]: "" }));
      timers.push(
        clock.setTimeout(() => {
          setText((t) => ({ ...t, [politeness]: message }));
        }, WRITE_DELAY_MS)
      );
      timers.push(
        clock.setTimeout(() => {
          // Drop stale text so browsing the page later does not find it.
          setText((t) => (t[politeness] === message ? { ...t, [politeness]: "" } : t));
        }, WRITE_DELAY_MS + CLEAR_AFTER_MS)
      );
    });
    return () => {
      unsubscribe();
      for (const timer of timers) clock.clearTimeout(timer);
    };
  }, []);

  return (
    <>
      <div
        className="ui-visually-hidden"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid={`${dataTestId}-polite`}
      >
        {text.polite}
      </div>
      <div
        className="ui-visually-hidden"
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        data-testid={`${dataTestId}-assertive`}
      >
        {text.assertive}
      </div>
    </>
  );
}
