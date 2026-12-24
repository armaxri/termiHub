import { useRef, useState, type ReactNode, type Ref } from "react";
import {
  Keyboard,
  Clipboard,
  Scaling,
  Maximize,
  EyeOff,
  Columns2,
  FolderOpen,
  Grid2x2,
  MoreHorizontal,
} from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  Tooltip,
  TooltipProvider,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { ConnectionTypeIcon } from "@/utils/connectionIcons";
import { useKeepFocusFromMenuItem } from "@/components/ui/useKeepFocusFromMenuItem";
import type { MonitorRect, ScaleMode } from "@/types/remoteDesktop";
import { SCALE_MODE_LABELS } from "@/types/remoteDesktop";
import { monitorLabel } from "./monitorLayout";
import { useReleaseChordLabel } from "./releaseChord";
import type { CommandKeyMode } from "./keyboardInput";
import { RemoteDesktopToolbarHint } from "./RemoteDesktopToolbarHint";
import { toolbarFitAt, useToolbarFit } from "./toolbarFit";

interface RemoteDesktopToolbarProps {
  /** Host label (badge). */
  host: string;
  /**
   * The connection type (`"rdp"` / `"vnc"`): the host label draws its type
   * glyph, the same one the tab and the sidebar row draw.
   */
  protocol: string;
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
  /** Whether the Clipboard popover is open. */
  clipboardOpen?: boolean;
  /** Ref to the Clipboard button, where focus returns when the popover closes. */
  clipboardButtonRef?: Ref<HTMLButtonElement>;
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

/** An action that moves into the "…" menu when the toolbar is narrow (#6938). */
interface OverflowAction {
  id: string;
  /** Menu text — the button's accessible name. */
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  testId: string;
}

/**
 * The one shared floating hover toolbar for graphical remote-desktop sessions
 * (#1680) — host badge, where the keyboard goes (#5836), resolution, Ctrl+Alt+Del,
 * clipboard, files (#4192), the scale mode by name (#5836), the multi-monitor viewport
 * selector (#3696), fullscreen, disconnect. Identical for every protocol; shown briefly
 * once the desktop first paints, then auto-hides via CSS when the pointer leaves the
 * surface. Icon actions compose from the shared `Button` primitive (icon-only ghost).
 *
 * In a narrow tab it squeezes itself step by step until it fits (#6938, see
 * {@link toolbarFitAt}): shorter labels first, then the secondary actions move
 * into a "More actions" menu. Clipboard, Files and Disconnect always stay inline.
 */
export function RemoteDesktopToolbar({
  host,
  protocol,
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
  clipboardOpen = false,
  clipboardButtonRef,
  captured = false,
  nextScaleMode,
  revealed = false,
}: RemoteDesktopToolbarProps) {
  const releaseChord = useReleaseChordLabel();
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useKeepFocusFromMenuItem();

  const scaleLabel = SCALE_MODE_LABELS[scaleMode];
  const scaleTitle = nextScaleMode
    ? `Scaling: ${scaleLabel} — click for ${SCALE_MODE_LABELS[nextScaleMode]}`
    : `Scaling: ${scaleLabel}`;
  const showWindowsKey = !viewOnly && commandKey === "ctrl" && !!onSendWindowsKey;
  const showMonitor = monitors.length >= 2 && !!onCycleViewport;
  const showFiles = filesButton !== "hidden" && !!onToggleFiles;
  const monitorTitle = showMonitor ? viewportTitle(monitors, viewport) : "";
  const monitorText = viewport === null ? "All" : `${viewport + 1}/${monitors.length}`;

  // Everything that changes the toolbar's width restarts the fit.
  const contentKey = [
    host,
    resolution ? `${resolution.width}x${resolution.height}` : "",
    viewOnly,
    captured,
    commandKey,
    releaseChord,
    showWindowsKey,
    showFiles,
    scaleMode,
    showMonitor ? monitorText : "",
  ].join("|");
  const fitLevel = useToolbarFit(toolbarRef, contentKey);
  const fit = toolbarFitAt(fitLevel);

  const overflow: OverflowAction[] = [];
  if (fit.overflowActions) {
    if (!viewOnly) {
      overflow.push({
        id: "cad",
        label: "Send Ctrl+Alt+Del",
        icon: <Keyboard size={ICON_SIZE.sm} />,
        onSelect: onSendCtrlAltDel,
        testId: "remote-desktop-cad",
      });
    }
    if (showWindowsKey && onSendWindowsKey) {
      overflow.push({
        id: "windows-key",
        label: "Send Windows key",
        icon: <Grid2x2 size={ICON_SIZE.sm} />,
        onSelect: onSendWindowsKey,
        testId: "remote-desktop-windows-key",
      });
    }
    overflow.push({
      id: "scale",
      label: scaleTitle.replace("click for", "switch to"),
      icon: <Scaling size={ICON_SIZE.sm} />,
      onSelect: onCycleScaleMode,
      testId: "remote-desktop-scale",
    });
  }
  if (fit.overflowMonitor && showMonitor && onCycleViewport) {
    overflow.push({
      id: "monitor",
      label: `${monitorTitle} — show the next`,
      icon: <Columns2 size={ICON_SIZE.sm} />,
      onSelect: onCycleViewport,
      testId: "remote-desktop-monitor",
    });
  }
  if (fit.overflowActions) {
    overflow.push({
      id: "fullscreen",
      label: "Fullscreen",
      icon: <Maximize size={ICON_SIZE.sm} />,
      onSelect: onToggleFullscreen,
      testId: "remote-desktop-fullscreen",
    });
  }

  const shown = revealed || menuOpen;
  // Icon-only actions name themselves in the shared Tooltip, shown on hover
  // and focus (rd-tab-1, #7524); the toolbar mounts its own provider.
  return (
    <TooltipProvider>
      <div
        ref={toolbarRef}
        className={`rd-toolbar${shown ? " rd-toolbar--revealed" : ""}`}
        data-testid="remote-desktop-toolbar"
        data-revealed={revealed ? "true" : undefined}
        data-fit={fitLevel}
      >
        <span className="rd-toolbar__host" title={host}>
          <ConnectionTypeIcon
            type={protocol}
            size={ICON_SIZE.sm}
            aria-hidden={fit.hostIconOnly || undefined}
          />
          {fit.hostIconOnly ? <span className="sr-only">{host}</span> : host}
        </span>
        {!viewOnly && (
          <RemoteDesktopToolbarHint
            captured={captured}
            releaseChord={releaseChord}
            commandKey={commandKey}
            compact={fit.compactHint}
            hideCommandNote={fit.dropCommandNote}
          />
        )}
        {resolution && !fit.hideResolution && (
          <span className="rd-toolbar__res">
            {resolution.width}×{resolution.height}
          </span>
        )}
        {!viewOnly && !fit.overflowActions && (
          <Tooltip content="Send Ctrl+Alt+Del" side="bottom">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<Keyboard size={ICON_SIZE.sm} />}
              aria-label="Send Ctrl+Alt+Del"
              onClick={onSendCtrlAltDel}
              data-testid="remote-desktop-cad"
            />
          </Tooltip>
        )}
        {showWindowsKey && !fit.overflowActions && (
          <Tooltip content="Send Windows key (⌘ is sent as Ctrl)" side="bottom">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<Grid2x2 size={ICON_SIZE.sm} />}
              aria-label="Send Windows key"
              onClick={onSendWindowsKey}
              data-testid="remote-desktop-windows-key"
            />
          </Tooltip>
        )}
        <Tooltip content="Clipboard" side="bottom">
          <Button
            ref={clipboardButtonRef}
            variant="ghost"
            size="sm"
            iconOnly
            icon={<Clipboard size={ICON_SIZE.sm} />}
            aria-label="Clipboard"
            aria-pressed={clipboardOpen}
            onClick={onToggleClipboard}
            data-testid="remote-desktop-clipboard-btn"
          />
        </Tooltip>
        {showFiles && (
          // The span anchors the tooltip (rd-tab-1, #7524). A Files button
          // without a file route is aria-disabled, not disabled, so it stays
          // in the tab order and its reason shows on keyboard focus too, and
          // screen readers hear the reason as its description (#7622).
          <Tooltip content={filesTitle} side="bottom">
            <span className="rd-toolbar__files">
              <Button
                ref={filesButtonRef}
                variant="ghost"
                size="sm"
                iconOnly
                icon={<FolderOpen size={ICON_SIZE.sm} />}
                aria-label="Files"
                aria-description={filesButton === "disabled" ? filesTitle : undefined}
                aria-pressed={filesOpen}
                aria-disabled={filesButton === "disabled" || undefined}
                onClick={filesButton === "disabled" ? undefined : onToggleFiles}
                data-testid="remote-desktop-files-btn"
                data-state={filesButton}
              />
              {filesButton === "warning" && (
                <span className="rd-toolbar__dot" data-testid="remote-desktop-files-warning" />
              )}
            </span>
          </Tooltip>
        )}
        {!fit.overflowActions && (
          <Button
            variant="ghost"
            size="sm"
            iconOnly={fit.iconOnlyScale}
            icon={<Scaling size={ICON_SIZE.sm} />}
            title={scaleTitle}
            aria-label={scaleTitle}
            onClick={onCycleScaleMode}
            data-testid="remote-desktop-scale"
            data-scale-mode={scaleMode}
          >
            {fit.iconOnlyScale ? undefined : scaleLabel}
          </Button>
        )}
        {showMonitor && !fit.overflowMonitor && (
          <Button
            variant="ghost"
            size="sm"
            icon={<Columns2 size={ICON_SIZE.sm} />}
            title={monitorTitle}
            aria-label={monitorTitle}
            onClick={onCycleViewport}
            data-testid="remote-desktop-monitor"
          >
            {monitorText}
          </Button>
        )}
        {!fit.overflowActions && (
          <Tooltip content="Fullscreen" side="bottom">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<Maximize size={ICON_SIZE.sm} />}
              aria-label="Fullscreen"
              onClick={onToggleFullscreen}
              data-testid="remote-desktop-fullscreen"
            />
          </Tooltip>
        )}
        {overflow.length > 0 && (
          <DropdownMenuRoot open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon={<MoreHorizontal size={ICON_SIZE.sm} />}
                title="More actions"
                aria-label="More actions"
                data-testid="remote-desktop-more"
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={4}
              onCloseAutoFocus={menu.onCloseAutoFocus}
              data-testid="remote-desktop-more-menu"
            >
              {overflow.map((action) => (
                <MenuItem
                  key={action.id}
                  icon={action.icon}
                  onSelect={menu.select(action.onSelect)}
                  data-testid={action.testId}
                >
                  {action.label}
                </MenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenuRoot>
        )}
        <Tooltip content="Disconnect" side="bottom">
          <Button
            variant="danger"
            size="sm"
            iconOnly
            icon={<MEANING_ICONS.disconnect size={ICON_SIZE.sm} />}
            aria-label="Disconnect"
            onClick={onDisconnect}
            data-testid="remote-desktop-disconnect"
          />
        </Tooltip>
        {viewOnly && (
          <span className="rd-toolbar__badge" data-testid="remote-desktop-viewonly">
            <EyeOff size={ICON_SIZE.sm} />
            View only
          </span>
        )}
      </div>
    </TooltipProvider>
  );
}
