import { forwardRef } from "react";
import { Square, type LucideIcon, type LucideProps } from "lucide-react";

/**
 * The one icon for "stop this running thing" (#8163): a session, a service, a
 * monitor, a network tool's run, a recording or an automation. Drawn solid: an
 * empty square reads as a box to tick (#6342). Play stays an outline. It is
 * also `MEANING_ICONS.stop` (#8245): Abort, Stop reconnecting, cancelling a
 * transfer and the state a stop leaves ("Connection aborted", a stopped run)
 * draw it too, in a neutral tone. A tab whose process exited by itself keeps
 * its own icon. Use it as any lucide icon: `<StopIcon size={ICON_SIZE.sm} />`.
 */
export const StopIcon: LucideIcon = forwardRef<SVGSVGElement, Omit<LucideProps, "ref">>(
  function StopIcon(props, ref) {
    return <Square ref={ref} fill="currentColor" {...props} />;
  }
);
