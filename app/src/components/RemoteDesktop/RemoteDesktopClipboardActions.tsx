import type { ReactNode } from "react";
import { RemoteDesktopPopoverActions } from "./RemoteDesktopPopoverAction";

interface RemoteDesktopClipboardActionsProps {
  /** The section's **Send … to remote** action (this computer → remote), if any. */
  send?: ReactNode;
  /** The section's **Copy … to this computer** action (remote → this computer), if any. */
  copy?: ReactNode;
}

/**
 * The action stack of one Clipboard popover section (#10076). Every section
 * (Text, Image, Files) lays out its actions through this, so the order is the
 * same everywhere: **Send** first, **Copy** second. A user who learnt "the top
 * button sends" in one section never overwrites the remote clipboard by
 * pressing it in another.
 */
export function RemoteDesktopClipboardActions({ send, copy }: RemoteDesktopClipboardActionsProps) {
  return (
    <div className="rd-clipboard__actions">
      <RemoteDesktopPopoverActions>
        {send}
        {copy}
      </RemoteDesktopPopoverActions>
    </div>
  );
}
