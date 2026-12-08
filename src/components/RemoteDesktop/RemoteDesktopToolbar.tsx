import type { Ref } from "react";
import {
  Monitor,
  Keyboard,
  Clipboard,
  Scaling,
  Maximize,
  EyeOff,
  LogOut,
  Columns2,
  FolderOpen,
  Grid2x2,
} from "lucide-react";
import { Button } from "@/components/ui";
import type { MonitorRect, ScaleMode } from "@/types/remoteDesktop";
import { SCALE_MODE_LABELS } from "@/types/remoteDesktop";
import { monitorLabel } from "./monitorLayout";
import { useReleaseChordLabel } from "./releaseChord";
import type { CommandKeyMode } from "./keyboardInput";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface RemoteDesktopToolbarProps {
  /** Host label (badge). */
  host: string;
  /** Current framebuffer resolution, or null before the first frame. */
  resolution: { width: number; height: number } | null;
  /** Whether the session is view-only (shows the badge, hides input actions). */
  viewOnly: boolean;
  /** Active scale mode (the button cycles through the three). */
  scaleMode: ScaleMode;
  onSendCtrlAltDel: () => void;
  /**
   * What ⌘ sends on macOS (#6930), disclosed in the keyboard hint; `null`
   * (other platforms) says nothing. With `"ctrl"` the toolbar also offers
   * {@link onSendWindowsKey}, the one way left to press the Windows key.
   */
  commandKey?: CommandKeyMode | null;
  /** Press and release the Windows/Super key on the remote. */
  onSendWindowsKey?: () => void;
  onToggleClipboard: () => void;
  onCycleScaleMode: () => void;
  onToggleFullscreen: () => void;
  onDisconnect: () => void;
  /**
   * The session's monitors in framebuffer coordinates (#3696). With two or
   * more, the viewport selector cycles "All monitors" → "Monitor 1" → … .
   */
  monitors?: MonitorRect[];
  /** The shown monitor's index, or `null` for all monitors. */
  viewport?: number | null;
  /** Advance the viewport selector: all → monitor 1 → … → all. */
  onCycleViewport?: () => void;
  /**
   * The Files button (#4192): `hidden` (view-only or no handler), `disabled`
   * (no file route — {@link filesTitle} says why), `active`, or `warning`
   * (the route's host refused, e.g. SFTP disabled — a warning dot).
   */
  filesButton?: FilesButtonState;
  /** Tooltip of the Files button (the reason when disabled or warning). */
  filesTitle?: string;
  /** Whether the Files popover is open. */
  filesOpen?: boolean;
  onToggleFiles?: () => void;
  /** Ref to the Files button, where focus returns when the popover closes (#6593). */
  filesButtonRef?: Ref<HTMLButtonElement>;
  /**
   * Whether the canvas holds the keyboard (#5836): the toolbar then says that
   * keystrokes go to the remote desktop and how to release them; otherwise
   * that they go to termiHub until the desktop is clicked.
   */
  captured?: boolean;
  /** The scale mode the scale button switches to next, named in its tooltip. */
  nextScaleMode?: ScaleMode;
  /**
   * Show the toolbar without hover (#5836): briefly once the desktop first
   * paints, so its actions are discoverable before it auto-hides.
   */
  revealed?: boolean;
}

/** The keyboard hint's ⌘ note (#6930): short in the bar, spelled out on hover. */
const COMMAND_KEY_NOTE: Record<CommandKeyMode, { label: string; title: string }> = {
  ctrl: {
    label: "⌘ = Ctrl",
    title: "⌘ is sent as Ctrl; change it in the keyboard settings",
  },
  meta: {
    label: "⌘ = Windows key",
    title: "⌘ is sent as the Windows key; change it in the keyboard settings",
  },
};

/** The Files button's state. */
export type FilesButtonState = "hidden" | "disabled" | "active" | "warning";

/** The viewport selector's current label. */
function viewportTitle(monitors: MonitorRect[], viewport: number | null): string {
  const current =
    viewport === null || !monitors[viewport]
      ? `All monitors (${monitors.length})`
      : monitorLabel(monitors[viewport], viewport);
  return `Showing: ${current}`;
}

/**
 * The one shared floating hover toolbar for graphical remote-desktop sessions
 * (#1680) — host badge, where the keyboard goes (#5836), resolution, Ctrl+Alt+Del,
 * clipboard, files (#4192), the scale mode by name (#5836), the multi-monitor viewport
 * selector (#3696), fullscreen, disconnect. Identical for every protocol; shown briefly
 * once the desktop first paints, then auto-hides via CSS when the pointer leaves the
 * surface. Icon actions compose from the shared `Button`
 * primitive (icon-only ghost).
 */
export function RemoteDesktopToolbar({
  host,
  resolution,
  viewOnly,
  scaleMode,
  onSendCtrlAltDel,
  commandKey = null,
  onSendWindowsKey,
  onToggleClipboard,
  onCycleScaleMode,
  onToggleFullscreen,
  onDisconnect,
  monitors = [],
  viewport = null,
  onCycleViewport,
  filesButton = "hidden",
  filesTitle = "Files",
  filesOpen = false,
  onToggleFiles,
  filesButtonRef,
  captured = false,
  nextScaleMode,
  revealed = false,
}: RemoteDesktopToolbarProps) {
  const releaseChord = useReleaseChordLabel();
  const commandNote = commandKey ? COMMAND_KEY_NOTE[commandKey] : null;
  const scaleLabel = SCALE_MODE_LABELS[scaleMode];
  const scaleTitle = nextScaleMode
    ? `Scaling: ${scaleLabel} — click for ${SCALE_MODE_LABELS[nextScaleMode]}`
    : `Scaling: ${scaleLabel}`;
  return (
    <div
      className={`rd-toolbar${revealed ? " rd-toolbar--revealed" : ""}`}
      data-testid="remote-desktop-toolbar"
      data-revealed={revealed ? "true" : undefined}
    >
      <span className="rd-toolbar__host">
        <Monitor size={ICON_SIZE.sm} />
        {host}
      </span>
      {!viewOnly &&
        (captured ? (
          <span
            className="rd-toolbar__hint rd-toolbar__hint--captured"
            title={
              commandNote
                ? `${commandNote.title}. Press ${releaseChord} to return keyboard focus to termiHub`
                : `Press ${releaseChord} to return keyboard focus to termiHub`
            }
            data-testid="remote-desktop-release-hint"
            data-state="captured"
            data-command-key={commandKey ?? undefined}
          >
            <Keyboard size={ICON_SIZE.sm} aria-hidden />
            Keyboard to remote ·{" "}
            {commandNote && (
              <>
                <span data-testid="remote-desktop-command-hint">{commandNote.label}</span> ·{" "}
              </>
            )}
            <kbd>{releaseChord}</kbd> release
          </span>
        ) : (
          <span
            className="rd-toolbar__hint"
            title={`Click the remote desktop to type into it; press ${releaseChord} to release it again`}
            data-testid="remote-desktop-release-hint"
            data-state="released"
          >
            Keyboard to termiHub · click the desktop to type
          </span>
        ))}
      {resolution && (
        <span className="rd-toolbar__res">
          {resolution.width}×{resolution.height}
        </span>
      )}
      {!viewOnly && (
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<Keyboard size={ICON_SIZE.sm} />}
          title="Send Ctrl+Alt+Del"
          onClick={onSendCtrlAltDel}
          data-testid="remote-desktop-cad"
        />
      )}
      {!viewOnly && commandKey === "ctrl" && onSendWindowsKey && (
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<Grid2x2 size={ICON_SIZE.sm} />}
          title="Send Windows key (⌘ is sent as Ctrl)"
          aria-label="Send Windows key"
          onClick={onSendWindowsKey}
          data-testid="remote-desktop-windows-key"
        />
      )}
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        icon={<Clipboard size={ICON_SIZE.sm} />}
        title="Clipboard"
        onClick={onToggleClipboard}
        data-testid="remote-desktop-clipboard-btn"
      />
      {filesButton !== "hidden" && onToggleFiles && (
        <span className="rd-toolbar__files" title={filesTitle}>
          <Button
            ref={filesButtonRef}
            variant="ghost"
            size="sm"
            iconOnly
            icon={<FolderOpen size={ICON_SIZE.sm} />}
            title={filesTitle}
            aria-label="Files"
            aria-pressed={filesOpen}
            disabled={filesButton === "disabled"}
            onClick={onToggleFiles}
            data-testid="remote-desktop-files-btn"
            data-state={filesButton}
          />
          {filesButton === "warning" && (
            <span className="rd-toolbar__dot" data-testid="remote-desktop-files-warning" />
          )}
        </span>
      )}
      <Button
        variant="ghost"
        size="sm"
        icon={<Scaling size={ICON_SIZE.sm} />}
        title={scaleTitle}
        aria-label={scaleTitle}
        onClick={onCycleScaleMode}
        data-testid="remote-desktop-scale"
        data-scale-mode={scaleMode}
      >
        {scaleLabel}
      </Button>
      {monitors.length >= 2 && onCycleViewport && (
        <Button
          variant="ghost"
          size="sm"
          icon={<Columns2 size={ICON_SIZE.sm} />}
          title={viewportTitle(monitors, viewport)}
          aria-label={viewportTitle(monitors, viewport)}
          onClick={onCycleViewport}
          data-testid="remote-desktop-monitor"
        >
          {viewport === null ? "All" : `${viewport + 1}/${monitors.length}`}
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        icon={<Maximize size={ICON_SIZE.sm} />}
        title="Fullscreen"
        onClick={onToggleFullscreen}
        data-testid="remote-desktop-fullscreen"
      />
      <Button
        variant="danger"
        size="sm"
        iconOnly
        icon={<LogOut size={ICON_SIZE.sm} />}
        title="Disconnect"
        onClick={onDisconnect}
        data-testid="remote-desktop-disconnect"
      />
      {viewOnly && (
        <span className="rd-toolbar__badge" data-testid="remote-desktop-viewonly">
          <EyeOff size={ICON_SIZE.sm} />
          View only
        </span>
      )}
    </div>
  );
}
