import { forwardRef } from "react";
import { createLucideIcon, type LucideIcon, type LucideProps } from "lucide-react";

/**
 * The stop glyph's square: 12 of the icon's 24 units, about 60% of the box with
 * its stroke, so it is never the size of a menu's check box (#9056). Lucide's
 * `Square` fills 20 of 24 units, as big as the empty box an on/off menu row
 * draws beside it, and drawn solid it read as a ticked check box.
 */
export const STOP_SQUARE = { x: 6, y: 6, size: 12, radius: 1.5 } as const;

const StopGlyph = createLucideIcon("stop", [
  [
    "rect",
    {
      x: String(STOP_SQUARE.x),
      y: String(STOP_SQUARE.y),
      width: String(STOP_SQUARE.size),
      height: String(STOP_SQUARE.size),
      rx: String(STOP_SQUARE.radius),
      key: "stop-square",
    },
  ],
]);

/** The class every Stop glyph carries; a menu row draws it in the error colour (#9056). */
export const STOP_ICON_CLASS = "ui-stop-icon";

/**
 * The one icon for "stop this running thing" (#8163): a session, a service, a
 * monitor, a network tool's run, a recording or an automation. A small solid
 * square: an empty square reads as a box to tick (#6342), and a full-size
 * solid one as a ticked box (#9056). Play stays an outline. In a menu row it
 * takes the error colour, as the toolbar's recording chip does, so it never
 * matches the text-coloured check boxes of the menu's on/off rows. It is
 * also `MEANING_ICONS.stop` (#8245): Abort, Stop reconnecting, cancelling a
 * transfer and the state a stop leaves ("Connection aborted", a stopped run)
 * draw it too, in a neutral tone. A tab whose process exited by itself keeps
 * its own icon. Use it as any lucide icon: `<StopIcon size={ICON_SIZE.sm} />`.
 */
export const StopIcon: LucideIcon = forwardRef<SVGSVGElement, Omit<LucideProps, "ref">>(
  function StopIcon({ className, ...props }, ref) {
    return (
      <StopGlyph
        ref={ref}
        fill="currentColor"
        className={className ? `${STOP_ICON_CLASS} ${className}` : STOP_ICON_CLASS}
        {...props}
      />
    );
  }
);
