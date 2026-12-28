import type { ReactNode } from "react";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import "./RemoteDesktopToolbarMark.css";

/** Props for {@link RemoteDesktopToolbarMark}. */
interface RemoteDesktopToolbarMarkProps {
  /** Whether the control wants a look: the warning triangle is then drawn. */
  warning: boolean;
  /** Test id of the warning triangle. */
  testId: string;
  /** Extra class for the wrapper. */
  className?: string;
  /** The one toolbar control the mark sits on. */
  children: ReactNode;
}

/**
 * A remote desktop toolbar control with its warning mark (#8477, #9768): the
 * warning triangle in the control's corner, on the toolbar's own background,
 * so it reads apart from the control's glyph. A glyph, not a coloured dot, so
 * the warning never differs from the normal state by colour alone. The Files
 * button (a refused file route) and the scaling control (a server that
 * refused to resize) draw it alike.
 */
export function RemoteDesktopToolbarMark({
  warning,
  testId,
  className,
  children,
}: RemoteDesktopToolbarMarkProps) {
  return (
    <span className={`rd-toolbar__marked${className ? ` ${className}` : ""}`}>
      {children}
      {warning && (
        <span className="rd-toolbar__warning" data-testid={testId}>
          <MEANING_ICONS.warning
            size={ICON_SIZE.xs}
            className={MEANING_TONE_CLASS.warning}
            aria-hidden
          />
        </span>
      )}
    </span>
  );
}
