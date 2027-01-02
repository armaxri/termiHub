import { useRef, type ReactNode } from "react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button } from "@/components/ui";
import { ConnectProgress } from "@/components/ui/ConnectProgress";
import { connectTypeLabel } from "@/utils/connectStages";
import {
  ConnectErrorDetails,
  ConnectFailureActions,
  ConnectFailureHint,
} from "@/components/Terminal/ConnectFailure";
import { connectionVerb } from "@/utils/connectionStateCopy";
import { ConnectTypeIcon } from "@/components/Terminal/ConnectTypeIcon";
import { graphicalStages } from "./graphicalStages";
import { clock } from "@/utils/clock";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface RemoteDesktopFirstFrameOverlayProps {
  host: string;
  /** `"rdp"` or `"vnc"`, for the type chip. */
  protocol: string;
  /** `user@host` of the SSH gateway for a tunnelled session, else `null`. */
  via: string | null;
  /** No frame painted within the first-frame timeout. */
  timedOut: boolean;
  /** Reconnect from scratch. */
  onRetry: () => void;
  /**
   * Open the saved connection's editor, or a new one prefilled for an unsaved
   * tab (#10235); omitted hides the action.
   */
  onEditConnection?: () => void;
  /** The edit action's words: Edit connection, or Edit as connection… (#10235). */
  editConnectionLabel?: string;
  onCloseTab: () => void;
  /**
   * Stop waiting (#5836): ends the session, and the tab rests on the
   * "Connection aborted" screen with Retry.
   */
  onAbort: () => void;
  /** Focus Retry when the timeout error appears on the visible tab. */
  isActive?: boolean;
  /**
   * The tab was moved here from another window and waits for its picture
   * (#9289), not for a fresh connect: the copy says so, and the resting
   * screen offers to request the picture again and to reconnect.
   */
  moved?: MovedViewProps;
}

/** What a moved tab's wait adds (#9289). */
export interface MovedViewProps {
  /** Why the full-frame request failed, or `null` when it did not fail. */
  requestError: string | null;
  /** Ask the still-connected session for a full frame again. */
  onRequestFrame: () => void;
}

/**
 * The headline while a moved tab waits for its picture (#9289). A busy screen
 * shows no host chip, so the headline names the host, like "Connecting to …".
 */
export function movedHeading(host: string): string {
  return `Showing ${host} in this window…`;
}

/** The headline once a moved tab got no picture (#9289). */
export const MOVED_NO_FRAME_HEADING = "No picture in this window";

/** What to try when a moved tab got no picture (#9289). */
export const MOVED_NO_FRAME_HINT =
  "The session is still connected, but no picture reached this window. Request the " +
  "picture again, or reconnect the session.";

/**
 * The headline while a connected session waits for its first frame (#5836):
 * the stepper shows Connect and Authenticate done, so the headline says what
 * is still pending instead of "Connecting to …".
 */
export const FIRST_FRAME_HEADING = "Waiting for the desktop…";

/**
 * What to try when no picture came (#8478): advice, so it is the failure
 * screen's plain hint, never the red raw-error box. There is no raw detail to
 * keep behind "Details": the backend reported no error, the frame never came.
 */
export const NO_FRAME_HINT =
  "The session is connected, but the server has sent no picture. The server may be " +
  "stuck or showing nothing — retry, or check the connection's display settings.";

/**
 * Overlay for a graphical session that is up but has not painted a frame yet
 * (#5626): the connect stepper with the first-frame step active, so the tab is
 * never a blank pane. The headline follows the stepper — connect and sign-in
 * are done, so it says "Waiting for the desktop…", never "Connecting to …" —
 * and Abort stops the wait (#5836). After the timeout it rests on a "No picture" state
 * with its advice as the plain hint and Retry, Edit connection (for a saved
 * connection, whose display settings the advice points at) and Close tab — the
 * shared failure row (#8478).
 */
export function RemoteDesktopFirstFrameOverlay({
  host,
  protocol,
  via,
  timedOut,
  onRetry,
  onEditConnection,
  editConnectionLabel,
  onCloseTab,
  onAbort,
  isActive = false,
  moved,
}: RemoteDesktopFirstFrameOverlayProps) {
  const startedAt = useRef(clock.now()).current;
  const common = {
    target: host,
    typeLabel: connectTypeLabel(protocol),
    typeIcon: <ConnectTypeIcon type={protocol} />,
    details: via ? [`via SSH ${via}`] : undefined,
    startedAt,
  };

  if (moved) {
    return (
      <MovedViewOverlay
        common={common}
        host={host}
        tunnelled={via !== null}
        timedOut={timedOut}
        moved={moved}
        onReconnect={onRetry}
        onCloseTab={onCloseTab}
        isActive={isActive}
      />
    );
  }

  if (timedOut) {
    const heading = "No picture from the remote desktop";
    return (
      <div className="rd-overlay" data-testid="remote-desktop-overlay-no-frame">
        <ConnectProgress
          {...common}
          phase="timeout"
          heading={heading}
          stages={graphicalStages("firstFrame", via !== null, true)}
          announcement={`${heading}. ${host}: ${NO_FRAME_HINT}`}
          autoFocusPrimaryAction={isActive}
          timeText=""
          actions={
            <ConnectFailureActions
              onRetry={onRetry}
              onEdit={onEditConnection}
              editLabel={editConnectionLabel}
              onClose={onCloseTab}
              testIds={{
                retry: "remote-desktop-first-frame-retry",
                edit: "remote-desktop-first-frame-edit",
                close: "remote-desktop-first-frame-close-tab",
              }}
            />
          }
        >
          <ConnectFailureHint hint={{ text: NO_FRAME_HINT }} />
        </ConnectProgress>
      </div>
    );
  }

  const status = "Connected, waiting for the picture…";
  return (
    <div className="rd-overlay" data-testid="remote-desktop-overlay-first-frame">
      <ConnectProgress
        {...common}
        phase="connecting"
        heading={FIRST_FRAME_HEADING}
        stages={graphicalStages("firstFrame", via !== null)}
        status={status}
        announcement={`${FIRST_FRAME_HEADING} ${host}: ${status}`}
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<MEANING_ICONS.stop size={ICON_SIZE.sm} />}
            onClick={onAbort}
            data-testid="remote-desktop-first-frame-abort"
          >
            Abort
          </Button>
        }
      />
    </div>
  );
}

interface MovedViewOverlayProps {
  common: {
    target: string;
    typeLabel: string;
    typeIcon: ReactNode;
    details: string[] | undefined;
    startedAt: number;
  };
  host: string;
  tunnelled: boolean;
  timedOut: boolean;
  moved: MovedViewProps;
  onReconnect: () => void;
  onCloseTab: () => void;
  isActive: boolean;
}

/**
 * The wait of a tab moved here from another window (#9289): the session is
 * still connected, so the headline says the desktop is being shown here —
 * never "Reconnecting", which means a dropped session. The wait is bounded by
 * the first-frame timeout; after it, or when the full-frame request failed,
 * it rests on "No picture in this window" with Request the picture again,
 * Reconnect and Close tab in the shared failure row.
 */
function MovedViewOverlay({
  common,
  host,
  tunnelled,
  timedOut,
  moved,
  onReconnect,
  onCloseTab,
  isActive,
}: MovedViewOverlayProps) {
  const { requestError, onRequestFrame } = moved;
  if (timedOut || requestError !== null) {
    const heading = MOVED_NO_FRAME_HEADING;
    return (
      <div className="rd-overlay" data-testid="remote-desktop-moved-no-frame">
        <ConnectProgress
          {...common}
          phase={requestError !== null ? "failed" : "timeout"}
          heading={heading}
          stages={graphicalStages("firstFrame", tunnelled, true)}
          announcement={`${heading}. ${host}: ${MOVED_NO_FRAME_HINT}`}
          autoFocusPrimaryAction={isActive}
          timeText=""
          actions={
            <ConnectFailureActions
              lead={
                <Button
                  size="sm"
                  variant="primary"
                  icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
                  onClick={onRequestFrame}
                  data-testid="remote-desktop-moved-request-frame"
                >
                  Request the picture again
                </Button>
              }
              afterRetry={
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
                  onClick={onReconnect}
                  data-testid="remote-desktop-moved-reconnect"
                >
                  {connectionVerb("reconnect")}
                </Button>
              }
              onClose={onCloseTab}
              testIds={{ close: "remote-desktop-moved-close-tab" }}
            />
          }
        >
          <ConnectFailureHint hint={{ text: MOVED_NO_FRAME_HINT }} />
          {requestError !== null && <ConnectErrorDetails error={requestError} />}
        </ConnectProgress>
      </div>
    );
  }

  const status = "Still connected, asking the server for a fresh picture…";
  const heading = movedHeading(host);
  return (
    <div className="rd-overlay" data-testid="remote-desktop-moved-view">
      <ConnectProgress
        {...common}
        phase="connecting"
        heading={heading}
        stages={graphicalStages("firstFrame", tunnelled)}
        status={status}
        announcement={`${heading} ${status}`}
      />
    </div>
  );
}
