import type { ReactNode } from "react";
import { CircleDot, Merge, Columns3, MoreHorizontal, Play, Radio } from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuCheckboxItem,
  MenuItem,
  MenuSeparator,
  Tooltip,
} from "@/components/ui";
import { StopIcon } from "@/components/ui/StopIcon";
import { t, tf } from "@/i18n/catalog";
import { transcriptName, type SessionLogInfo } from "@/store/sessionLoggingState";
import { quoteName } from "@/utils/joinWords";
import { getActionAccelerator, withActionAccelerator } from "@/services/keybindings";
import { actionLabel, actionTitle } from "@/services/actionLabel";
import { useAppStore } from "@/store/appStore";
import { selectRunTarget } from "@/hooks/useCommandStateLabels";
import { SerialLineMenuItems } from "./SerialLineMenuItems";
import { TelnetMenuItems } from "./TelnetMenuItems";
import { MEANING_ICONS } from "@/utils/meaningIcons";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Keeps the open menu this far from every window edge (same as the file browser menu, #5624). */
export const TERMINAL_MENU_EDGE_PADDING = 8;

/**
 * The automation the toolbar stops, in words (#8581): the playback that types
 * keys, or the step-by-step run in the active terminal (`activeTerminalRun`).
 */
export interface ToolbarRun {
  /** The chip and the "…" row (#8735): `Stop “Health check” (step 2 of 3)`. */
  chipLabel: string;
}

/** State and callbacks of the actions that live in the "…" menu. */
export interface TerminalToolbarMoreProps {
  broadcastActive: boolean;
  /**
   * The broadcast chip's label (#9114): "Broadcasting" on the source,
   * "Broadcasting from “source”" on any other tab. Defaults to "Broadcasting".
   */
  broadcastLabel?: string;
  onToggleBroadcast: () => void;
  loggingActive: boolean;
  /**
   * The active session's transcript, once known (#8816, #8817): the logging
   * chip names its file, and says so when writing to it fails.
   */
  loggingTranscript?: SessionLogInfo | null;
  onToggleLogging: () => void;
  /**
   * What the recording chip says; `null` while nothing is recorded, or while the
   * strip above the terminals stops it.
   */
  recordingLabel: string | null;
  /** Something is recorded, with or without a chip. */
  recording: boolean;
  onToggleRecording: () => void;
  /** The running automation, whichever kind; `null` while none runs here. */
  run: ToolbarRun | null;
  onRunAutomation: () => void;
  /** Stop `run`, the same way every other Stop does (`stopRunningAutomation`). */
  onStopRun: () => void;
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
  /**
   * Maximize the active tab over the window, or restore it (#8864). Absent
   * without an active tab, which hides the row.
   */
  onToggleMaximize?: () => void;
  /** A tab is maximized, so the row reads "Restore panel" (#8864). */
  maximized?: boolean;
  /** The active tab when it is a connected, direct serial terminal (#6753). */
  serialTab?: { id: string; sessionId: string } | null;
  /** The active tab when it is a connected, direct telnet terminal (#9546). */
  telnetTab?: { id: string; sessionId: string } | null;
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
    broadcastLabel,
    onToggleBroadcast,
    loggingActive,
    onToggleLogging,
    recordingLabel,
    onToggleRecording,
    run,
    onStopRun,
  } = props;
  const moreLabel = t("terminalToolbar.more");
  const activeCount =
    Number(broadcastActive) +
    Number(loggingActive) +
    Number(recordingLabel !== null) +
    Number(run !== null);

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
              label={broadcastLabel ?? t("terminalToolbar.chip.broadcast")}
              tooltip={actionTitle("toggle-broadcast", { broadcasting: true })}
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
              icon={<StopIcon size={ICON_SIZE.xs} />}
              tone="recording"
              onClick={onToggleRecording}
              testId="terminal-view-active-recording"
            />
          )}
          {run && (
            <ActiveChip
              label={run.chipLabel}
              tooltip={actionTitle("play-macro", { runningAutomation: run.chipLabel })}
              icon={<StopIcon size={ICON_SIZE.xs} />}
              tone="run"
              onClick={onStopRun}
              testId="terminal-view-active-playback"
            />
          )}
          {loggingActive && (
            <ActiveChip
              {...loggingChip(props.loggingTranscript ?? null)}
              icon={<StopIcon size={ICON_SIZE.xs} />}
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
  run,
  onRunAutomation,
  onStopRun,
  onMergePanel,
  onEvenOutPanels,
  onToggleMaximize,
  maximized = false,
  serialTab,
  telnetTab,
}: TerminalToolbarMoreProps) {
  // Every row is named by its action (#8735), as the palette and Keyboard
  // settings name it; a toggle by what a click does now.
  const runTarget = useAppStore(selectRunTarget);
  const MaximizeIcon = maximized ? MEANING_ICONS.restorePanel : MEANING_ICONS.maximizePanel;
  return (
    <>
      {onToggleMaximize && (
        <>
          <MenuItem
            icon={<MaximizeIcon size={ICON_SIZE.sm} />}
            shortcut={getActionAccelerator("zoom-panel")}
            onSelect={onToggleMaximize}
            data-testid="terminal-view-maximize-panel"
          >
            {actionLabel("zoom-panel", { maximized })}
          </MenuItem>
          {!onMergePanel && <MenuSeparator />}
        </>
      )}
      {onMergePanel && (
        <>
          <MenuItem
            icon={<Merge size={ICON_SIZE.sm} />}
            shortcut={getActionAccelerator("merge-panel")}
            onSelect={onMergePanel}
            data-testid="terminal-view-merge-panel"
          >
            {actionLabel("merge-panel")}
          </MenuItem>
          {onEvenOutPanels && (
            <MenuItem
              icon={<Columns3 size={ICON_SIZE.sm} />}
              shortcut={getActionAccelerator("even-out-panels")}
              onSelect={onEvenOutPanels}
              data-testid="terminal-view-even-out-panels"
            >
              {actionLabel("even-out-panels")}
            </MenuItem>
          )}
          <MenuSeparator />
        </>
      )}
      <MenuItem
        icon={<Radio size={ICON_SIZE.sm} />}
        shortcut={getActionAccelerator("toggle-broadcast")}
        onSelect={onToggleBroadcast}
        data-active={broadcastActive}
        data-testid="terminal-view-broadcast"
      >
        {/* A click asks for the scope (#1956), so the idle row never names one. */}
        {actionLabel("toggle-broadcast", { broadcasting: broadcastActive })}
      </MenuItem>
      <MenuCheckboxItem
        shortcut={getActionAccelerator("toggle-session-logging")}
        checked={loggingActive}
        onSelect={onToggleLogging}
        description={t("terminalToolbar.logging.description")}
        data-active={loggingActive}
        data-testid="terminal-view-toggle-logging"
      >
        {actionLabel("toggle-session-logging")}
      </MenuCheckboxItem>
      <MenuSeparator />
      <MenuItem
        icon={recording ? <StopIcon size={ICON_SIZE.xs} /> : <CircleDot size={ICON_SIZE.sm} />}
        shortcut={getActionAccelerator("toggle-macro-recording")}
        onSelect={onToggleRecording}
        data-active={recording}
        data-testid="terminal-view-record"
      >
        {actionLabel("toggle-macro-recording", { recording, runTarget })}
      </MenuItem>
      <MenuItem
        icon={run ? <StopIcon size={ICON_SIZE.xs} /> : <Play size={ICON_SIZE.sm} />}
        shortcut={getActionAccelerator("play-macro")}
        onSelect={run ? onStopRun : onRunAutomation}
        data-active={run !== null}
        data-testid="terminal-view-run-automation"
      >
        {actionLabel("play-macro", { runningAutomation: run?.chipLabel ?? null })}
      </MenuItem>
      {serialTab && <SerialLineMenuItems tab={serialTab} testIdPrefix="terminal-view" />}
      {telnetTab && <TelnetMenuItems tab={telnetTab} testIdPrefix="terminal-view" />}
    </>
  );
}

/**
 * The logging chip's words and tone (#8817). Like the recording chip it is a
 * control that says what a click does ("Stop logging"); the tooltip names the
 * transcript, and a transcript that can no longer be written turns it to the
 * error tone with the reason, so the chip never claims output is kept when it
 * is not.
 */
export function loggingChip(transcript: SessionLogInfo | null): {
  label: string;
  tooltip: string;
  tone: "logging" | "error";
} {
  if (transcript?.writeError) {
    return {
      label: t("terminalToolbar.chip.loggingFailing"),
      tooltip: tf("terminalToolbar.chip.loggingFailed", {
        file: quoteName(transcriptName(transcript.path)),
        error: transcript.writeError,
      }),
      tone: "error",
    };
  }
  const tooltip = transcript
    ? withActionAccelerator(
        tf("terminalToolbar.chip.loggingTo", { file: quoteName(transcriptName(transcript.path)) }),
        "toggle-session-logging"
      )
    : actionTitle("toggle-session-logging", { logging: true });
  return { label: t("terminalToolbar.chip.logging"), tooltip, tone: "logging" };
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
  tone: "broadcast" | "recording" | "run" | "logging" | "error";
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
