import type { ReactNode } from "react";
import {
  CircleDot,
  Merge,
  Columns3,
  MoreHorizontal,
  Play,
  Radio,
  ScrollText,
  Square,
} from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuCheckboxItem,
  MenuCheckSlot,
  MenuItem,
  MenuSeparator,
  Tooltip,
} from "@/components/ui";
import { typedPercent } from "@/utils/runProgress";
import { t, tf } from "@/i18n/catalog";
import { getActionAccelerator, withActionAccelerator } from "@/services/keybindings";
import { SerialLineMenuItems } from "./SerialLineMenuItems";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Keeps the open menu this far from every window edge (same as the file browser menu, #5624). */
export const TERMINAL_MENU_EDGE_PADDING = 8;

/** Progress of a running automation, as the store reports it. */
export interface PlaybackProgress {
  /** The automation's name. */
  macroName: string;
  played: number;
  total: number;
  /** The terminals it still runs in, when there were several. */
  targetTabIds?: readonly string[];
}

/** State and callbacks of the actions that live in the "…" menu. */
export interface TerminalToolbarMoreProps {
  broadcastActive: boolean;
  onToggleBroadcast: () => void;
  loggingActive: boolean;
  onToggleLogging: () => void;
  /**
   * What the recording chip says; `null` while nothing is recorded, or while the
   * strip above the terminals stops it.
   */
  recordingLabel: string | null;
  /** Something is recorded, with or without a chip. */
  recording: boolean;
  onToggleRecording: () => void;
  playback: PlaybackProgress | null;
  onRunAutomation: () => void;
  onStopPlayback: () => void;
  /**
   * Merge the active split into its neighbour, keeping its sessions (#6750).
   * Omitted with one panel, which hides the row.
   */
  onMergePanel?: () => void;
  /**
   * Give every panel of each split the same size (#7062). Absent with one
   * panel, which hides the row.
   */
  onEvenOutPanels?: () => void;
  /** The active tab when it is a connected, direct serial terminal (#6753). */
  serialTab?: { id: string; sessionId: string } | null;
}

/**
 * The session and automation half of the terminal toolbar (#5756): broadcast,
 * session logging, Record and Run automation are entries of one "…" menu,
 * each with its keyboard shortcut right-aligned (from the keybinding registry,
 * so it follows the platform and any user override).
 *
 * Session logging is an on/off setting, so its row is the shared check-box row
 * (#5849, #8044): the label stays put ("Log session output") and the box plus
 * `aria-checked` say whether it is on. Recording is a running action like
 * broadcast and playback, so its row names what a click does: "Record
 * automation", and "Stop recording" while one runs (the chip's words, #8044).
 * Every row keeps the check-box column so the labels line up.
 *
 * An action that is running stays visible without opening the menu: it shows
 * as a labelled chip beside the layout icons ("Broadcasting", "Recording", …),
 * and a click on the chip stops it. A dot on "…" alone would say *something*
 * is on but not what, and broadcast mirrors every keystroke into other
 * terminals — the user must see that by name and be one click from stopping it.
 */
export function TerminalToolbarMore(props: TerminalToolbarMoreProps) {
  const {
    broadcastActive,
    onToggleBroadcast,
    loggingActive,
    onToggleLogging,
    recordingLabel,
    onToggleRecording,
    playback,
    onStopPlayback,
  } = props;
  const moreLabel = t("terminalToolbar.more");
  const terminals = playback?.targetTabIds?.length ?? 1;
  // It stops the run in every terminal, so it says in how many.
  const playbackLabel = !playback
    ? ""
    : terminals > 1
      ? tf("terminalToolbar.chip.playbackSeveral", { name: playback.macroName, count: terminals })
      : tf("terminalToolbar.chip.playback", {
          name: playback.macroName,
          percent: typedPercent(playback.played, playback.total),
        });
  const activeCount =
    Number(broadcastActive) +
    Number(loggingActive) +
    Number(recordingLabel !== null) +
    Number(playback !== null);

  return (
    <>
      {activeCount > 0 && (
        <div
          className="terminal-view__active-states"
          role="group"
          aria-label="Running actions"
          data-testid="terminal-view-active-states"
        >
          {broadcastActive && (
            <ActiveChip
              label={t("terminalToolbar.chip.broadcast")}
              tooltip={withActionAccelerator(
                t("terminalToolbar.broadcast.stop"),
                "toggle-broadcast"
              )}
              icon={<Radio size={ICON_SIZE.sm} />}
              tone="broadcast"
              onClick={onToggleBroadcast}
              testId="terminal-view-active-broadcast"
            />
          )}
          {recordingLabel !== null && (
            <ActiveChip
              label={recordingLabel}
              tooltip={withActionAccelerator(recordingLabel, "toggle-macro-recording")}
              icon={<Square size={ICON_SIZE.xs} fill="currentColor" />}
              tone="recording"
              onClick={onToggleRecording}
              testId="terminal-view-active-recording"
            />
          )}
          {playback && (
            <ActiveChip
              label={playbackLabel}
              tooltip={withActionAccelerator(playbackLabel, "play-macro")}
              icon={<Square size={ICON_SIZE.xs} fill="currentColor" />}
              tone="run"
              onClick={onStopPlayback}
              testId="terminal-view-active-playback"
            />
          )}
          {loggingActive && (
            <ActiveChip
              label={t("terminalToolbar.chip.logging")}
              tooltip={withActionAccelerator(
                t("terminalToolbar.logging.stop"),
                "toggle-session-logging"
              )}
              icon={<ScrollText size={ICON_SIZE.sm} />}
              tone="active"
              onClick={onToggleLogging}
              testId="terminal-view-active-logging"
            />
          )}
        </div>
      )}
      <DropdownMenuRoot>
        <Tooltip content={moreLabel} side="bottom">
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<MoreHorizontal size={ICON_SIZE.md} />}
              aria-label={moreLabel}
              data-active-count={activeCount}
              data-testid="terminal-view-more-actions"
            />
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent
          align="end"
          side="bottom"
          sideOffset={4}
          collisionPadding={TERMINAL_MENU_EDGE_PADDING}
          data-testid="terminal-view-more-menu"
        >
          <MoreMenuItems {...props} />
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </>
  );
}

/**
 * The menu's rows. Rendered only while the menu is open, so each opening reads
 * the current shortcut bindings.
 */
function MoreMenuItems({
  broadcastActive,
  onToggleBroadcast,
  loggingActive,
  onToggleLogging,
  recording,
  onToggleRecording,
  playback,
  onRunAutomation,
  onStopPlayback,
  onMergePanel,
  onEvenOutPanels,
  serialTab,
}: TerminalToolbarMoreProps) {
  return (
    <>
      {onMergePanel && (
        <>
          <MenuItem
            icon={<RowIcon icon={<Merge size={ICON_SIZE.sm} />} />}
            shortcut={getActionAccelerator("merge-panel")}
            onSelect={onMergePanel}
            data-testid="terminal-view-merge-panel"
          >
            {t("terminalToolbar.mergePanel")}
          </MenuItem>
          {onEvenOutPanels && (
            <MenuItem
              icon={<RowIcon icon={<Columns3 size={ICON_SIZE.sm} />} />}
              shortcut={getActionAccelerator("even-out-panels")}
              onSelect={onEvenOutPanels}
              data-testid="terminal-view-even-out-panels"
            >
              {t("terminalToolbar.evenOutPanels")}
            </MenuItem>
          )}
          <MenuSeparator />
        </>
      )}
      <MenuItem
        icon={<RowIcon icon={<Radio size={ICON_SIZE.sm} />} />}
        shortcut={getActionAccelerator("toggle-broadcast")}
        onSelect={onToggleBroadcast}
        data-active={broadcastActive}
        data-testid="terminal-view-broadcast"
      >
        {broadcastActive
          ? t("terminalToolbar.broadcast.stop")
          : t("terminalToolbar.broadcast.start")}
      </MenuItem>
      <MenuCheckboxItem
        icon={<ScrollText size={ICON_SIZE.sm} />}
        shortcut={getActionAccelerator("toggle-session-logging")}
        checked={loggingActive}
        onSelect={onToggleLogging}
        description={t("terminalToolbar.logging.description")}
        data-active={loggingActive}
        data-testid="terminal-view-toggle-logging"
      >
        {t("terminalToolbar.logging.start")}
      </MenuCheckboxItem>
      <MenuSeparator />
      <MenuItem
        icon={
          <RowIcon
            icon={
              recording ? (
                <Square size={ICON_SIZE.xs} fill="currentColor" />
              ) : (
                <CircleDot size={ICON_SIZE.sm} />
              )
            }
          />
        }
        shortcut={getActionAccelerator("toggle-macro-recording")}
        onSelect={onToggleRecording}
        data-active={recording}
        data-testid="terminal-view-record"
      >
        {recording ? t("terminalToolbar.record.stop") : t("terminalToolbar.record.start")}
      </MenuItem>
      <MenuItem
        icon={
          <RowIcon
            icon={
              playback ? (
                <Square size={ICON_SIZE.xs} fill="currentColor" />
              ) : (
                <Play size={ICON_SIZE.sm} />
              )
            }
          />
        }
        shortcut={getActionAccelerator("play-macro")}
        onSelect={playback ? onStopPlayback : onRunAutomation}
        data-active={playback !== null}
        data-testid="terminal-view-run-automation"
      >
        {playback
          ? tf("terminalToolbar.play.stop", {
              percent: typedPercent(playback.played, playback.total),
            })
          : t("terminalToolbar.play.start")}
      </MenuItem>
      {serialTab && (
        <SerialLineMenuItems
          tab={serialTab}
          rowIcon={(icon) => <RowIcon icon={icon} />}
          testIdPrefix="terminal-view"
        />
      )}
    </>
  );
}

/**
 * A command row's leading column: the empty check-box column, then the
 * action's icon, so its label lines up with the check-box rows' (#8044).
 */
function RowIcon({ icon }: { icon: ReactNode }) {
  return (
    <>
      <MenuCheckSlot />
      {icon}
    </>
  );
}

/** A running action, named, that stops it on click. */
function ActiveChip({
  label,
  tooltip,
  icon,
  tone,
  onClick,
  testId,
}: {
  label: string;
  tooltip: string;
  icon: ReactNode;
  tone: "broadcast" | "recording" | "run" | "active";
  onClick: () => void;
  testId: string;
}) {
  return (
    <Tooltip content={tooltip} side="bottom">
      <Button
        variant="ghost"
        size="sm"
        icon={icon}
        className={`terminal-view__state-chip terminal-view__state-chip--${tone}`}
        onClick={onClick}
        aria-label={tooltip}
        data-testid={testId}
      >
        {label}
      </Button>
    </Tooltip>
  );
}
