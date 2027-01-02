import { useRef, useState, type ReactNode, type Ref } from "react";
import {
  ChevronDown,
  Clipboard,
  Proportions,
  Maximize,
  Minimize,
  EyeOff,
  Columns2,
  Grid2x2,
  MoreHorizontal,
} from "lucide-react";
import {
  Badge,
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTick,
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
import { RemoteDesktopToolbarMark } from "./RemoteDesktopToolbarMark";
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
  /** Active scale mode, ticked in the scaling menu. */
  scaleMode: ScaleMode;
  /**
   * The scale modes the session offers, in menu order (a fixed-resolution
   * session has no "Resize remote to tab"). Defaults to every mode.
   */
  scaleModes?: readonly ScaleMode[];
  /**
   * Why the server refused to resize to follow the tab (#9768), or `null`.
   * The scaling control then carries the warning mark, and "Match window" is
   * off with this reason. {@link scaleMode} is already the mode in effect.
   */
  resizeRefused?: string | null;
  /** Whether the remote desktop fills the screen: the button then offers to exit. */
  fullscreen?: boolean;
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
  /** Switch to a scale mode chosen in the scaling menu. */
  onScaleModeChange: (mode: ScaleMode) => void;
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
   * (the route's host refused, e.g. SFTP disabled — a warning triangle).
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

/** Every scale mode, in menu order. */
const ALL_SCALE_MODES: readonly ScaleMode[] = ["fit", "pixel", "match"];

/** An action that moves into the "…" menu when the toolbar is narrow (#6938). */
interface OverflowAction {
  id: string;
  /** Menu text — the button's accessible name. */
  label: string;
  icon: ReactNode;
  /** The command; absent for the scaling sub-menu. */
  onSelect?: () => void;
  testId: string;
  /** The "Scaling ▸" sub-menu of the scale modes rather than a command (#8477). */
  scaling?: boolean;
}

/**
 * The one shared floating hover toolbar for graphical remote-desktop sessions
 * (#1680) — host badge, the view-only badge or where the keyboard goes (#5836),
 * resolution, Ctrl+Alt+Del, clipboard, files (#4192), the scaling menu (the current
 * mode by name, the three modes with the current one ticked, #8477), the multi-monitor
 * viewport selector (#3696), full screen (or Exit full screen), and Disconnect, always
 * last. Identical for every protocol; shown briefly once the desktop first paints, then
 * auto-hides via CSS when the pointer leaves the surface. Icon actions compose from the
 * shared `Button` primitive (icon-only ghost) and name themselves in the shared Tooltip.
 * Each glyph means one thing (#8477): the keyboard is the keyboard chip's, and Send
 * Ctrl+Alt+Del draws its own meaning glyph.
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
  scaleModes = ALL_SCALE_MODES,
  resizeRefused = null,
  fullscreen = false,
  onSendCtrlAltDel,
  commandKey = null,
  onSendWindowsKey,
  onToggleClipboard,
  onScaleModeChange,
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
  revealed = false,
}: RemoteDesktopToolbarProps) {
  const releaseChord = useReleaseChordLabel();
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scaleOpen, setScaleOpen] = useState(false);
  const menu = useKeepFocusFromMenuItem();
  const scaleMenu = useKeepFocusFromMenuItem();

  const scaleLabel = SCALE_MODE_LABELS[scaleMode];
  const scaleTitle = `Scaling: ${scaleLabel}`;
  const fullscreenLabel = fullscreen ? "Exit full screen" : "Full screen";
  const FullscreenIcon = fullscreen ? Minimize : Maximize;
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
    resizeRefused !== null,
    fullscreen,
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
        icon: <MEANING_ICONS.ctrlAltDel size={ICON_SIZE.sm} />,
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
      label: "Scaling",
      icon: <Proportions size={ICON_SIZE.sm} />,
      testId: "remote-desktop-scale",
      scaling: true,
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
      label: fullscreenLabel,
      icon: <FullscreenIcon size={ICON_SIZE.sm} />,
      onSelect: onToggleFullscreen,
      testId: "remote-desktop-fullscreen",
    });
  }

  const shown = revealed || menuOpen || scaleOpen;
  // The scale modes as ticked single-choice rows, in the inline menu and in
  // the "More actions" sub-menu alike (the FileSortSubmenu pattern, #8477).
  const scaleChoices = (select: typeof menu.select) => (
    <MenuRadioGroup value={scaleMode}>
      {scaleModes.map((mode) => (
        <MenuRadioItem
          key={mode}
          value={mode}
          onSelect={select(() => onScaleModeChange(mode))}
          disabledReason={mode === "match" ? resizeRefused : null}
          data-testid={`remote-desktop-scale-${mode}`}
        >
          <MenuTick />
          {SCALE_MODE_LABELS[mode]}
        </MenuRadioItem>
      ))}
    </MenuRadioGroup>
  );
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
        {/* The host names itself in the shared Tooltip (#9770): at the narrow
            fit levels only its type glyph is left in the bar. */}
        <Tooltip content={host} side="bottom">
          <span className="rd-toolbar__host">
            <ConnectionTypeIcon
              type={protocol}
              size={ICON_SIZE.sm}
              aria-hidden={fit.hostIconOnly || undefined}
            />
            {fit.hostIconOnly ? <span className="sr-only">{host}</span> : host}
          </span>
        </Tooltip>
        {viewOnly && (
          // A status chip, so it stands with the host, before the actions:
          // Disconnect stays the last control in every state (#8477).
          <Badge
            tone="warning"
            icon={<EyeOff size={ICON_SIZE.xs} />}
            data-testid="remote-desktop-viewonly"
          >
            View only
          </Badge>
        )}
        {!viewOnly && (
          <RemoteDesktopToolbarHint
            captured={captured}
            releaseChord={releaseChord}
            commandKey={commandKey}
            compact={fit.compactHint}
            hideCommandNote={fit.dropCommandNote}
            fullscreen={fullscreen}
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
              icon={<MEANING_ICONS.ctrlAltDel size={ICON_SIZE.sm} />}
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
        {/* A toggle's name tooltip is held shut while its popover is open, so
            it never covers the popover's header and close button (#9292). */}
        <Tooltip content="Clipboard" side="bottom" open={clipboardOpen ? false : undefined}>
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
          // The mark holds the warning badge (rd-tab-1, #7524). A Files button
          // without a file route is off with a reason (#7622, #9023): it stays
          // in the tab order, its tooltip says why on keyboard focus too, and
          // screen readers hear the reason as its description.
          <RemoteDesktopToolbarMark
            className="rd-toolbar__files"
            warning={filesButton === "warning"}
            testId="remote-desktop-files-warning"
          >
            <Button
              ref={filesButtonRef}
              variant="ghost"
              size="sm"
              iconOnly
              icon={<MEANING_ICONS.remoteDesktopFiles size={ICON_SIZE.sm} />}
              aria-label="Files"
              aria-pressed={filesOpen}
              tooltip={filesOpen ? null : filesTitle}
              tooltipSide="bottom"
              disabledReason={filesButton === "disabled" ? filesTitle : null}
              onClick={onToggleFiles}
              data-testid="remote-desktop-files-btn"
              data-state={filesButton}
            />
          </RemoteDesktopToolbarMark>
        )}
        {!fit.overflowActions && (
          // A drop-down of the three modes (#8477), drawn like every toolbar
          // drop-down (ResponsiveToolbar): the current mode by name and a
          // chevron, the modes ticked inside.
          <RemoteDesktopToolbarMark
            warning={resizeRefused !== null}
            testId="remote-desktop-scale-warning"
          >
            <DropdownMenuRoot open={scaleOpen} onOpenChange={setScaleOpen}>
              <Tooltip
                content={resizeRefused ? `Scaling: ${resizeRefused}` : "Scaling"}
                side="bottom"
              >
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly={fit.iconOnlyScale}
                    icon={<Proportions size={ICON_SIZE.sm} />}
                    aria-label={scaleTitle}
                    data-testid="remote-desktop-scale"
                    data-scale-mode={scaleMode}
                  >
                    {fit.iconOnlyScale ? undefined : (
                      <>
                        {scaleLabel}
                        <ChevronDown size={ICON_SIZE.xs} aria-hidden />
                      </>
                    )}
                  </Button>
                </DropdownMenuTrigger>
              </Tooltip>
              <DropdownMenuContent
                align="start"
                sideOffset={4}
                onCloseAutoFocus={scaleMenu.onCloseAutoFocus}
                data-testid="remote-desktop-scale-menu"
              >
                {scaleChoices(scaleMenu.select)}
              </DropdownMenuContent>
            </DropdownMenuRoot>
          </RemoteDesktopToolbarMark>
        )}
        {showMonitor && !fit.overflowMonitor && (
          <Tooltip content={`${monitorTitle} — show the next`} side="bottom">
            <Button
              variant="ghost"
              size="sm"
              icon={<Columns2 size={ICON_SIZE.sm} />}
              aria-label={monitorTitle}
              onClick={onCycleViewport}
              data-testid="remote-desktop-monitor"
            >
              {monitorText}
            </Button>
          </Tooltip>
        )}
        {!fit.overflowActions && (
          <Tooltip content={fullscreenLabel} side="bottom">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<FullscreenIcon size={ICON_SIZE.sm} />}
              aria-label={fullscreenLabel}
              aria-pressed={fullscreen}
              onClick={onToggleFullscreen}
              data-testid="remote-desktop-fullscreen"
              data-state={fullscreen ? "on" : "off"}
            />
          </Tooltip>
        )}
        {overflow.length > 0 && (
          <DropdownMenuRoot open={menuOpen} onOpenChange={setMenuOpen}>
            <Tooltip content="More actions" side="bottom">
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon={<MoreHorizontal size={ICON_SIZE.sm} />}
                  aria-label="More actions"
                  data-testid="remote-desktop-more"
                />
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent
              align="end"
              sideOffset={4}
              onCloseAutoFocus={menu.onCloseAutoFocus}
              data-testid="remote-desktop-more-menu"
            >
              {overflow.map((action) =>
                action.scaling ? (
                  <MenuSub key={action.id}>
                    <MenuSubTrigger
                      icon={action.icon}
                      hint={scaleLabel}
                      aria-label={scaleTitle}
                      data-testid={action.testId}
                      data-scale-mode={scaleMode}
                    >
                      {action.label}
                    </MenuSubTrigger>
                    <MenuSubContent sideOffset={4} data-testid="remote-desktop-scale-menu">
                      {scaleChoices(menu.select)}
                    </MenuSubContent>
                  </MenuSub>
                ) : (
                  <MenuItem
                    key={action.id}
                    icon={action.icon}
                    onSelect={action.onSelect && menu.select(action.onSelect)}
                    data-testid={action.testId}
                  >
                    {action.label}
                  </MenuItem>
                )
              )}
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
      </div>
    </TooltipProvider>
  );
}
