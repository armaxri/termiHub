import { useId } from "react";
import { RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui";
import { ConnectProgress } from "@/components/ui/ConnectProgress";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  connectionStateHeading,
  connectionVerb,
  sessionEndedCause,
} from "@/utils/connectionStateCopy";
import { SESSION_END_ICONS, SESSION_END_TONES } from "./sessionEndIcons";

/** Props for {@link FileBrowserEndedScreen}. */
export interface FileBrowserEndedScreenProps {
  target: string;
  typeLabel: string;
  typeIcon: React.ReactNode;
  startedAt: number;
  isVisible: boolean;
  onReconnect: () => void;
  onClose: () => void;
}

/**
 * The resting screen after the tab's Disconnect (#9550), drawn like a remote
 * desktop's "Session ended": the user's own end, with Reconnect as the
 * primary, focused action and Close tab beside it.
 */
export function FileBrowserEndedScreen({
  target,
  typeLabel,
  typeIcon,
  startedAt,
  isVisible,
  onReconnect,
  onClose,
}: FileBrowserEndedScreenProps) {
  const heading = connectionStateHeading("ended");
  const cause = sessionEndedCause("user");
  const EndIcon = SESSION_END_ICONS.user;
  const causeId = useId();
  return (
    <ConnectProgress
      phase="ended"
      heading={heading}
      target={target}
      typeLabel={typeLabel}
      typeIcon={typeIcon}
      startedAt={startedAt}
      badgeIcon={
        <EndIcon
          size={ICON_SIZE.xl}
          className={`file-browser-tab__end-icon--${SESSION_END_TONES.user}`}
          aria-hidden
        />
      }
      // The user's own Disconnect is a polite state change (#4514).
      announce="polite"
      announcement={`${heading}. ${cause}`}
      describedBy={causeId}
      autoFocusPrimaryAction={isVisible}
      timeText=""
      actions={
        <>
          <Button
            variant="primary"
            size="sm"
            icon={<RefreshCw size={ICON_SIZE.sm} />}
            onClick={onReconnect}
            data-testid="file-browser-tab-reconnect"
          >
            {connectionVerb("reconnect")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={<X size={ICON_SIZE.sm} />}
            onClick={onClose}
            data-testid="file-browser-tab-close-ended"
          >
            Close tab
          </Button>
        </>
      }
      data-testid="file-browser-tab-ended"
    >
      <div
        id={causeId}
        className="file-browser-tab__ended-cause"
        data-testid="file-browser-tab-ended-cause"
      >
        {cause}
      </div>
    </ConnectProgress>
  );
}
