import { Fragment, type ReactNode } from "react";
import {
  ClipboardCopy,
  Eraser,
  FileDown,
  FileSearch,
  ListRestart,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  type LucideIcon,
} from "lucide-react";
import { MenuCheckboxItem, MenuItem, MenuSeparator, StopIcon } from "@/components/ui";
import { t } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { actionMenuEntry } from "@/services/actionLabel";
import { commandIcon } from "@/services/commandIcons";
import type { TerminalTab } from "@/types/terminal";
import type { TabStatus } from "@/utils/tabStatus";
import { endSessionMenuLabel, isLocalProcessTab, sessionEndActionLabel } from "./dropCopy";
import {
  TabManagementClose,
  TabManagementColor,
  TabManagementMaximize,
  TabManagementTop,
  type TabManagementActions,
} from "./TabManagementMenu";

/**
 * The one item list of a terminal tab's menus (#7928). The tab's right-click
 * menu and the in-terminal context menu both render it, so they offer the
 * same tab actions in the same order, with the same words, icons, key hints
 * and test ids. The in-terminal menu puts its selection items (Copy selection,
 * Paste, Select all, Find…) and its panel items (Split) above it; the tab
 * strip adds the items only a tab in a strip can do (see
 * {@link STRIP_ONLY_TAB_ITEMS}).
 *
 * The tab-wide items (Rename, Pin, Set color…, Close) are the shared
 * tab-management items every tab kind uses (#7061), so a terminal never words
 * them differently from any other tab.
 */

/**
 * What an ended, dropped or failed session's menus offer at the top (#7928):
 * the primary action of its session-end strip.
 * - `reconnect`: a session over a link (SSH, serial, telnet, an agent).
 * - `restart`: a local process (local shell, WSL, Docker), started again.
 * - `new-shell`: an agent session that could not be recovered (#2512).
 */
export type SessionMenuAction = "reconnect" | "restart" | "new-shell";

/** The wording of the session-lost strip's action (#2512), shared with the menus. */
export const START_NEW_SHELL_LABEL = "Start new shell";

/**
 * The session action a terminal tab's menus offer, from its status mark: one
 * for an ended (`disconnected`, `exited`) or failed session, or an agent setup
 * tab whose setup was cancelled (#8282), none while it is live, connecting or
 * controlled elsewhere.
 */
export function sessionMenuActionFor(
  tab: Pick<TerminalTab, "contentType" | "config">,
  status: TabStatus | undefined,
  sessionLost = false
): SessionMenuAction | null {
  if (tab.contentType !== "terminal") return null;
  if (sessionLost) return "new-shell";
  if (
    status !== "disconnected" &&
    status !== "exited" &&
    status !== "failed" &&
    status !== "cancelled"
  ) {
    return null;
  }
  return isLocalProcessTab(tab.config) ? "restart" : "reconnect";
}

/** The label of a session menu action: the session-end strip's own words. */
function sessionMenuActionLabel(action: SessionMenuAction): string {
  return action === "new-shell" ? START_NEW_SHELL_LABEL : sessionEndActionLabel(action);
}

const SESSION_ACTION_ICONS: Record<SessionMenuAction, LucideIcon> = {
  reconnect: RefreshCw,
  restart: RotateCcw,
  "new-shell": Plus,
};

/**
 * Items of the tab menu that only a tab in a strip offers, because they need
 * the strip around it (#7928): the move items, the bulk closes, the stop
 * buttons of the tab's own badges and "Focus <window>". The in-terminal menu
 * leaves them out; every other tab item is in both menus.
 */
export const STRIP_ONLY_TAB_ITEMS: readonly string[] = [
  "tab-context-stop-recording",
  "tab-context-stop-automation",
  "tab-context-move-left",
  "tab-context-move-right",
  "tab-context-move-new-panel",
  "tab-context-move-panel",
  "tab-context-move-new-window",
  "tab-context-move-window",
  "tab-context-move-all-window",
  "tab-context-focus-owning-window",
  "tab-context-close-others",
  "tab-context-close-right",
  "tab-context-close-all",
];

/** The state and actions a terminal tab's item list is built from. */
export interface TerminalTabMenuInput extends Pick<
  TabManagementActions,
  | "onRename"
  | "onPin"
  | "pinned"
  | "onSetColor"
  | "onCloseOthers"
  | "onCloseToRight"
  | "onCloseAll"
  | "keepsPinned"
> {
  /** Close the tab; omitted where the menu cannot close it. */
  onClose?: () => void;
  /** The tab's connection, for the wording of End session / Disconnect. */
  config: TerminalTab["config"];
  /** What the menus offer for an ended or failed session; `null` while it is live. */
  sessionAction: SessionMenuAction | null;
  /** Run {@link sessionAction}. */
  onSessionAction?: (action: SessionMenuAction) => void;
  /** End the live session, keeping the tab (#7077); omitted when there is none. */
  onEndSession?: () => void;
  /** Stop the recording of this tab; omitted when none runs. */
  onStopRecording?: () => void;
  /** Stop logging this tab's output (#8817); omitted while it does not log. */
  onStopLogging?: () => void;
  /** Stop the automation typing into this tab; omitted when none runs. */
  onStopAutomation?: () => void;
  /** Run an automation into this terminal (#7159); omitted while one runs. */
  onRunAutomation?: () => void;
  onSave?: () => void;
  onOpenInEditor?: () => void;
  onCopyAll?: () => void;
  onClear?: () => void;
  /** Reset the terminal emulator a program left garbled (#8832). */
  onReset?: () => void;
  /** Make this terminal's text 1 px bigger, for this session (#8835). */
  onIncreaseTextSize?: () => void;
  /** Make this terminal's text 1 px smaller, for this session (#8835). */
  onDecreaseTextSize?: () => void;
  /** Back to the setting's text size; given only while the tab differs from it. */
  onResetTextSize?: () => void;
  horizontalScrolling?: boolean;
  onToggleHorizontalScrolling?: () => void;
  /** Maximize the tab over the window, or restore it (#8864). */
  onToggleMaximize?: () => void;
  /** The tab is the maximized one, so the item reads "Restore panel" (#8864). */
  maximized?: boolean;
  /** The strip's move items (#4329, #6750, #1901). */
  moveSection?: ReactNode;
  /** The strip's "Focus <window>" item (#2872). */
  focusWindowItem?: ReactNode;
}

/** One entry of a tab's item list. */
export type TabMenuEntry =
  | {
      kind: "item";
      /** The item's one test id, the same in every menu. */
      testId: string;
      label: string;
      icon: LucideIcon;
      /** The key hint from the one keymap; `null` when the action has none. */
      shortcut?: string | null;
      onSelect: () => void;
    }
  | {
      kind: "check";
      testId: string;
      label: string;
      /** No icon: the shared row's check box stands in the icon column (#8367). */
      checked: boolean;
      onSelect: () => void;
    }
  | { kind: "separator" }
  /** A shared section that renders its own items (rename, colour, close, move). */
  | { kind: "node"; key: string; node: ReactNode };

/**
 * The ordered item list of a terminal tab's menu (#7928). Items whose action
 * is not given are left out; separators between sections are collapsed by
 * {@link TabMenuEntries}.
 */
export function terminalTabMenuItems(input: TerminalTabMenuInput): TabMenuEntry[] {
  const entries: TabMenuEntry[] = [];
  const sep = () => entries.push({ kind: "separator" });
  const { sessionAction, onSessionAction } = input;

  // A session that ended, dropped or failed: the strip's primary action first.
  if (sessionAction && onSessionAction) {
    entries.push({
      kind: "item",
      testId: "tab-context-session-action",
      label: sessionMenuActionLabel(sessionAction),
      icon: SESSION_ACTION_ICONS[sessionAction],
      onSelect: () => onSessionAction(sessionAction),
    });
    sep();
  }

  entries.push({
    kind: "node",
    key: "identity",
    node: <TabManagementTop onRename={input.onRename} onPin={input.onPin} pinned={input.pinned} />,
  });
  if (input.onStopRecording) {
    entries.push({
      kind: "item",
      testId: "tab-context-stop-recording",
      label: "Stop recording",
      icon: StopIcon,
      onSelect: input.onStopRecording,
    });
  }
  if (input.onStopLogging) {
    entries.push({
      kind: "item",
      testId: "tab-context-stop-logging",
      label: t("terminalToolbar.logging.stop"),
      icon: StopIcon,
      onSelect: input.onStopLogging,
    });
  }
  if (input.onStopAutomation) {
    entries.push({
      kind: "item",
      testId: "tab-context-stop-automation",
      label: "Stop automation",
      icon: StopIcon,
      onSelect: input.onStopAutomation,
    });
  }
  if (input.onRunAutomation) {
    entries.push({
      kind: "item",
      testId: "tab-context-run-automation",
      label: "Run automation…",
      icon: Play,
      onSelect: input.onRunAutomation,
    });
  }
  // End session only while there is a live session; an ended one offers the
  // session action above instead.
  if (input.onEndSession && !sessionAction) {
    sep();
    entries.push({
      kind: "item",
      testId: "tab-context-disconnect",
      label: endSessionMenuLabel(input.config),
      // A local shell is ended, not disconnected (#7077).
      icon: isLocalProcessTab(input.config) ? StopIcon : MEANING_ICONS.disconnect,
      onSelect: input.onEndSession,
    });
  }

  if (input.onToggleMaximize) {
    sep();
    entries.push({
      kind: "node",
      key: "maximize",
      node: (
        <TabManagementMaximize
          onToggleMaximize={input.onToggleMaximize}
          maximized={input.maximized}
        />
      ),
    });
  }

  if (input.moveSection) {
    sep();
    entries.push({ kind: "node", key: "move", node: input.moveSection });
  }

  sep();
  if (input.onSave) {
    entries.push({
      kind: "item",
      testId: "tab-context-save",
      label: "Save to file…",
      icon: FileDown,
      onSelect: input.onSave,
    });
  }
  if (input.onOpenInEditor) {
    entries.push({
      kind: "item",
      testId: "tab-context-open-in-editor",
      label: "Open in editor",
      icon: FileSearch,
      onSelect: input.onOpenInEditor,
    });
  }
  if (input.onCopyAll) {
    entries.push({
      kind: "item",
      testId: "tab-context-copy",
      label: "Copy all",
      icon: ClipboardCopy,
      onSelect: input.onCopyAll,
    });
  }
  if (input.onClear) {
    entries.push({
      kind: "item",
      testId: "tab-context-clear",
      icon: Eraser,
      ...actionMenuEntry("clear-terminal"),
      onSelect: input.onClear,
    });
  }
  if (input.onReset) {
    entries.push({
      kind: "item",
      testId: "tab-context-reset",
      icon: ListRestart,
      ...actionMenuEntry("reset-terminal"),
      onSelect: input.onReset,
    });
  }

  // Text size (#8835): the Cmd/Ctrl + = / - / 0 actions, named and keyed as in
  // the palette. Reset only while the tab differs from the setting.
  sep();
  const textSizeRows: [string, string, (() => void) | undefined][] = [
    ["tab-context-text-bigger", "increase-terminal-text", input.onIncreaseTextSize],
    ["tab-context-text-smaller", "decrease-terminal-text", input.onDecreaseTextSize],
    ["tab-context-text-reset", "reset-terminal-text", input.onResetTextSize],
  ];
  for (const [testId, action, onSelect] of textSizeRows) {
    if (!onSelect) continue;
    entries.push({
      kind: "item",
      testId,
      icon: commandIcon(action),
      ...actionMenuEntry(action),
      onSelect,
    });
  }

  if (input.onToggleHorizontalScrolling) {
    sep();
    entries.push({
      kind: "check",
      testId: "tab-context-horizontal-scroll",
      label: "Horizontal scrolling",
      checked: input.horizontalScrolling ?? false,
      onSelect: input.onToggleHorizontalScrolling,
    });
  }

  sep();
  entries.push({
    kind: "node",
    key: "color",
    node: <TabManagementColor onSetColor={input.onSetColor} />,
  });
  if (input.focusWindowItem) {
    entries.push({ kind: "node", key: "focus-window", node: input.focusWindowItem });
  }

  if (input.onClose) {
    const onClose = input.onClose;
    sep();
    entries.push({
      kind: "node",
      key: "close",
      node: (
        <TabManagementClose
          onClose={onClose}
          onCloseOthers={input.onCloseOthers}
          onCloseToRight={input.onCloseToRight}
          onCloseAll={input.onCloseAll}
          keepsPinned={input.keepsPinned}
        />
      ),
    });
  }
  return entries;
}

/** Drop leading, trailing and doubled separators. */
function tidySeparators(entries: readonly TabMenuEntry[]): TabMenuEntry[] {
  const out: TabMenuEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === "separator") {
      if (out.length === 0 || out[out.length - 1].kind === "separator") continue;
    }
    out.push(entry);
  }
  while (out.length > 0 && out[out.length - 1].kind === "separator") out.pop();
  return out;
}

/** Renders a tab's item list (#7928) into the surrounding menu. */
export function TabMenuEntries({ entries }: { entries: readonly TabMenuEntry[] }) {
  return (
    <>
      {tidySeparators(entries).map((entry, index) => {
        switch (entry.kind) {
          case "separator":
            return <MenuSeparator key={`sep-${index}`} />;
          case "node":
            return <Fragment key={entry.key}>{entry.node}</Fragment>;
          case "check": {
            return (
              <MenuCheckboxItem
                key={entry.testId}
                checked={entry.checked}
                onSelect={() => entry.onSelect()}
                data-testid={entry.testId}
              >
                {entry.label}
              </MenuCheckboxItem>
            );
          }
          case "item": {
            const Icon = entry.icon;
            return (
              <MenuItem
                key={entry.testId}
                shortcut={entry.shortcut ?? undefined}
                onSelect={() => entry.onSelect()}
                data-testid={entry.testId}
              >
                <Icon size={ICON_SIZE.sm} /> {entry.label}
              </MenuItem>
            );
          }
        }
      })}
    </>
  );
}
