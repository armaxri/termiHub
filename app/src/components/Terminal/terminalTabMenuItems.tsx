import { Fragment, type ReactNode } from "react";
import {
  ALargeSmall,
  Cast,
  ClipboardCopy,
  Eraser,
  FileDown,
  FileSearch,
  FolderOpen,
  ListRestart,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ScrollText,
  type LucideIcon,
} from "lucide-react";
import {
  MenuCheckboxItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  StopIcon,
} from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { actionMenuEntry } from "@/services/actionLabel";
import { commandIcon } from "@/services/commandIcons";
import {
  terminalTextSizeStepOffReason,
  type TerminalTextSizeLimit,
} from "@/services/terminalTextSizeLimits";
import type { TerminalTab } from "@/types/terminal";
import type { TabStatus } from "@/utils/tabStatus";
import { paneSessionKind } from "@/utils/tabLiveSession";
import { endSessionMenuLabel, isLocalProcessTab, sessionEndActionLabel } from "./dropCopy";
import {
  TabManagementClose,
  TabManagementColor,
  TabManagementMaximize,
  TabManagementTop,
  type TabManagementActions,
} from "./TabManagementMenu";
import { TabMenuItemRow } from "./TabMenuItemRow";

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
 * controlled elsewhere. A remote desktop (#9542) or a file browser (#9550)
 * that ended or failed offers Reconnect.
 */
export function sessionMenuActionFor(
  tab: Pick<TerminalTab, "contentType" | "config">,
  status: TabStatus | undefined,
  sessionLost = false
): SessionMenuAction | null {
  if (paneSessionKind(tab.contentType)) {
    return status === "disconnected" || status === "failed" ? "reconnect" : null;
  }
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
export function sessionMenuActionLabel(action: SessionMenuAction): string {
  return action === "new-shell" ? START_NEW_SHELL_LABEL : sessionEndActionLabel(action);
}

/** The store actions a session menu action runs. */
export interface SessionMenuActionRunner {
  reconnectTerminal: (tabId: string) => void;
  startFreshShellForTab: (tabId: string) => void;
}

/**
 * Run a session menu action (#7928) through the same store actions as the
 * session-end strip: Reconnect and Restart start the session again
 * (`reconnectTerminal`), Start new shell replaces a lost one
 * (`startFreshShellForTab`, #2512). A refused run's toast offers it too (#9029).
 */
export function runSessionMenuActionWith(
  store: SessionMenuActionRunner,
  tabId: string,
  action: SessionMenuAction
): void {
  if (action === "new-shell") store.startFreshShellForTab(tabId);
  else store.reconnectTerminal(tabId);
}

/** The icon of a session menu action, the session-end strip's own. */
export const SESSION_ACTION_ICONS: Record<SessionMenuAction, LucideIcon> = {
  reconnect: RefreshCw,
  restart: RotateCcw,
  "new-shell": Plus,
};

/**
 * Items of the tab menu that only a tab in a strip offers, because they need
 * the strip around it (#7928): the move items, the bulk closes, the stop
 * button of the tab's automation badge and "Focus <window>". The in-terminal menu
 * leaves them out; every other tab item is in both menus.
 */
export const STRIP_ONLY_TAB_ITEMS: readonly string[] = [
  "tab-context-stop-automation",
  "tab-context-move-left",
  "tab-context-move-right",
  "tab-context-move-new-panel",
  "tab-context-move-panel",
  "tab-context-move-group",
  "tab-context-move-group-new",
  "tab-context-move-new-window",
  "tab-context-move-window",
  "tab-context-move-all-window",
  "tab-context-focus-owning-window",
  "tab-context-close-others",
  "tab-context-close-right",
  "tab-context-close-all",
];

/** "Reveal in file browser": the terminal path link's words (#8872), also an editor tab's (#9234). */
export const REVEAL_IN_FILE_BROWSER_LABEL = "Reveal in file browser";

/** "Copy path": the file browser's and terminal path link's words, also an editor tab's (#9234). */
export const COPY_PATH_LABEL = "Copy path";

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
  /**
   * A tab whose pane owns its session, a remote desktop (#9542) or a file
   * browser (#9550): its session is disconnected, never ended.
   */
  paneSession?: boolean;
  /** What the menus offer for an ended or failed session; `null` while it is live. */
  sessionAction: SessionMenuAction | null;
  /** Run {@link sessionAction}. */
  onSessionAction?: (action: SessionMenuAction) => void;
  /** End the live session, keeping the tab (#7077); omitted when there is none. */
  onEndSession?: () => void;
  /** Stop the automation typing into this tab; omitted when none runs. */
  onStopAutomation?: () => void;
  /** Run an automation into this terminal (#7159); omitted while one runs. */
  onRunAutomation?: () => void;
  /**
   * The terminal's Broadcast rows (#9116), `<TerminalBroadcastMenuItems>`:
   * "Start broadcasting input…" while none runs, else "Add to / Remove from
   * broadcast" and "Stop broadcasting input". Omitted for a tab that is not a
   * terminal. Passed in, as the move items are, because the rows read the
   * store, which this list must not import.
   */
  broadcastSection?: ReactNode;
  /**
   * The terminal's logging and recording rows (#9750),
   * `<TerminalSessionMenuItems>`: "Log session output" and "Start recording in
   * <tab>" / "Stop recording", acting on this tab. Omitted for a tab that is
   * not a terminal; passed in for the same reason as {@link broadcastSection}.
   */
  sessionSection?: ReactNode;
  /**
   * An editor tab's file (#9234): open the file browser at its folder with
   * the file selected, the words and glyph of a terminal path link's item.
   */
  onRevealInFileBrowser?: () => void;
  /** An editor tab's file (#9234): put its full path on the clipboard. */
  onCopyPath?: () => void;
  onSave?: () => void;
  onOpenInEditor?: () => void;
  onCopyAll?: () => void;
  /**
   * The Output submenu's last-command rows (#9862), `<CommandOutputMenuItems>`:
   * Copy and Select last command output, off while the shell sends no marks.
   * Passed in for the same reason as {@link broadcastSection}.
   */
  outputSection?: ReactNode;
  onClear?: () => void;
  /** Reset the terminal emulator a program left garbled (#8832). */
  onReset?: () => void;
  /** Make this terminal's text 1 px bigger, for this session (#8835). */
  onIncreaseTextSize?: () => void;
  /** Make this terminal's text 1 px smaller, for this session (#8835). */
  onDecreaseTextSize?: () => void;
  /**
   * Back to the setting's text size; given only while the tab differs from it.
   * Without it the submenu's Reset row is shown disabled (#8978).
   */
  onResetTextSize?: () => void;
  /** The tab's own text size in px while it differs from the setting (#8978). */
  textSizeOverride?: number;
  /** The tab's size while at a limit (#9460): Bigger or Smaller is shown disabled. */
  textSizeAtLimit?: { limit: TerminalTextSizeLimit; size: number };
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
      /**
       * Why it is off (a submenu's Reset with nothing to reset): shown but not
       * selectable, still reachable by arrows and saying why (#9023).
       */
      disabledReason?: string | null;
      onSelect: () => void;
    }
  | {
      kind: "check";
      testId: string;
      label: string;
      /** No icon: the shared row's check box stands in the icon column (#8367). */
      checked: boolean;
      /** The key hint from the one keymap; `null` when the action has none. */
      shortcut?: string | null;
      /** A muted line under the label saying what it does. */
      description?: string;
      onSelect: () => void;
    }
  | { kind: "separator" }
  /**
   * One row that opens a submenu of items (#8978): the shared `MenuSub`, so
   * a group of related actions costs one row of a long menu.
   */
  | {
      kind: "submenu";
      testId: string;
      label: string;
      icon: LucideIcon;
      /** Trailing secondary text on the row (the tab's own text size). */
      hint?: string;
      items: TabMenuItemEntry[];
      /** Shared sections the submenu renders after its items (the Session rows, #9750). */
      content?: ReactNode;
    }
  /** A shared section that renders its own items (rename, colour, close, move). */
  | { kind: "node"; key: string; node: ReactNode };

/** A plain item row, as a submenu holds them. */
export type TabMenuItemEntry = Extract<TabMenuEntry, { kind: "item" }>;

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
  // What runs in the tab (#9750): Broadcast, Log session output and Record,
  // in the toolbar "…" menu's order and words, share one "Session ▸" row, so
  // the menus still fit the minimum window whole with all three. A running
  // broadcast's Add / Remove rows go there too, and do not lengthen the menu.
  if (input.broadcastSection || input.sessionSection) {
    entries.push({
      kind: "submenu",
      testId: "tab-context-session",
      label: t("terminal.session.menu"),
      // Not the pulse: that glyph means Ping only (#8177).
      icon: Cast,
      items: [],
      content: (
        <>
          {input.broadcastSection}
          {input.sessionSection}
        </>
      ),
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
  // session action above instead. It closes the group of what runs in the
  // tab rather than a group of its own, so the menus still fit the minimum
  // window whole with the Broadcast row (#9116).
  if (input.onEndSession && !sessionAction) {
    entries.push({
      kind: "item",
      testId: "tab-context-disconnect",
      label: input.paneSession ? t("drop.menu.disconnect") : endSessionMenuLabel(input.config),
      // A local shell is ended, not disconnected (#7077).
      icon:
        !input.paneSession && isLocalProcessTab(input.config) ? StopIcon : MEANING_ICONS.disconnect,
      onSelect: input.onEndSession,
    });
  }

  // The view of the tab (#8978), one group: Maximize panel (#8864), then for a
  // terminal Text size ▸ (#8835; three rows of their own pushed the Close items
  // below the fold at the minimum window) and Horizontal scrolling.
  sep();
  if (input.onToggleMaximize) {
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
  if (input.onIncreaseTextSize && input.onDecreaseTextSize) {
    entries.push(
      textSizeSubmenu(
        input.onIncreaseTextSize,
        input.onDecreaseTextSize,
        input.onResetTextSize,
        input.textSizeOverride,
        input.textSizeAtLimit
      )
    );
  }
  if (input.onToggleHorizontalScrolling) {
    entries.push({
      kind: "check",
      testId: "tab-context-horizontal-scroll",
      label: "Horizontal scrolling",
      checked: input.horizontalScrolling ?? false,
      onSelect: input.onToggleHorizontalScrolling,
    });
  }

  // The strip's move items share the view group rather than a group of their
  // own: Maximize panel and the moves both place the tab in the window, and
  // with "Move to tab group" (#9418) the strip's menu still fits the minimum
  // window whole. The in-terminal menu has no move items, so it is unchanged.
  if (input.moveSection) {
    entries.push({ kind: "node", key: "move", node: input.moveSection });
  }

  // The terminal's output (#8978): Copy all, Save to file… and Open in editor
  // share one "Output ▸" row, so the menus fit the minimum window whole.
  // An editor tab's file (#9234) takes this group, the tab's own section.
  sep();
  if (input.onRevealInFileBrowser) {
    entries.push({
      kind: "item",
      testId: "tab-context-reveal-in-file-browser",
      label: REVEAL_IN_FILE_BROWSER_LABEL,
      icon: FolderOpen,
      onSelect: input.onRevealInFileBrowser,
    });
  }
  if (input.onCopyPath) {
    entries.push({
      kind: "item",
      testId: "tab-context-copy-path",
      label: COPY_PATH_LABEL,
      icon: MEANING_ICONS.copyPath,
      onSelect: input.onCopyPath,
    });
  }
  const outputItems = terminalOutputItems(input);
  if (outputItems.length > 0) {
    entries.push({
      kind: "submenu",
      testId: "tab-context-output",
      label: t("terminal.output.menu"),
      icon: ScrollText,
      items: outputItems,
      content: input.outputSection,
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

  sep();
  entries.push({
    kind: "node",
    key: "color",
    node: <TabManagementColor onSetColor={input.onSetColor} />,
  });
  if (input.focusWindowItem) {
    entries.push({ kind: "node", key: "focus-window", node: input.focusWindowItem });
  }

  // Close tab shares the tab-management group with Set color… (#9116).
  if (input.onClose) {
    const onClose = input.onClose;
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

/** The items of the Output submenu (#8978); those whose action is not given are left out. */
function terminalOutputItems(input: TerminalTabMenuInput): TabMenuItemEntry[] {
  const rows: [string, string, LucideIcon, (() => void) | undefined][] = [
    ["tab-context-copy", "Copy all", ClipboardCopy, input.onCopyAll],
    ["tab-context-save", "Save to file…", FileDown, input.onSave],
    ["tab-context-open-in-editor", "Open in editor", FileSearch, input.onOpenInEditor],
  ];
  return rows.flatMap(([testId, label, icon, onSelect]) =>
    onSelect ? [{ kind: "item" as const, testId, label, icon, onSelect }] : []
  );
}

/** The rows of the Text size submenu (#8978): test id and palette action. */
export const TEXT_SIZE_SUBMENU_ROWS = [
  { testId: "tab-context-text-bigger", action: "increase-terminal-text" },
  { testId: "tab-context-text-smaller", action: "decrease-terminal-text" },
  { testId: "tab-context-text-reset", action: "reset-terminal-text" },
] as const;

/**
 * "Text size ▸" (#8978): the Cmd/Ctrl + = / - / 0 actions of one tab, named
 * and keyed as in the palette. The row names the tab's own size while it
 * differs from the setting; Reset stays in place, disabled, while it does not.
 * At a limit of the range, Bigger or Smaller is off the same way (#9460).
 */
function textSizeSubmenu(
  onIncrease: () => void,
  onDecrease: () => void,
  onReset: (() => void) | undefined,
  override: number | undefined,
  atLimit: { limit: TerminalTextSizeLimit; size: number } | undefined
): TabMenuEntry {
  // The palette's Bigger / Smaller text read the same reason (#9652).
  const biggerOff = atLimit ? terminalTextSizeStepOffReason(1, atLimit.size) : null;
  const smallerOff = atLimit ? terminalTextSizeStepOffReason(-1, atLimit.size) : null;
  const rows: { onSelect: (() => void) | undefined; offReason: string }[] = [
    { onSelect: biggerOff ? undefined : onIncrease, offReason: biggerOff ?? "" },
    { onSelect: smallerOff ? undefined : onDecrease, offReason: smallerOff ?? "" },
    { onSelect: onReset, offReason: t("terminal.textSize.resetOff") },
  ];
  return {
    kind: "submenu",
    testId: "tab-context-text-size",
    label: t("terminal.textSize.menu"),
    icon: ALargeSmall,
    hint: override != null ? tf("terminal.textSize.badge", { size: override }) : undefined,
    items: TEXT_SIZE_SUBMENU_ROWS.map(({ testId, action }, i) => {
      const { onSelect, offReason } = rows[i];
      return {
        kind: "item",
        testId,
        icon: commandIcon(action),
        ...actionMenuEntry(action),
        disabledReason: onSelect ? null : offReason,
        onSelect: () => onSelect?.(),
      };
    }),
  };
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
                shortcut={entry.shortcut ?? undefined}
                description={entry.description}
                onSelect={() => entry.onSelect()}
                data-testid={entry.testId}
              >
                {entry.label}
              </MenuCheckboxItem>
            );
          }
          case "item":
            return <TabMenuItemRow key={entry.testId} entry={entry} />;
          case "submenu": {
            const Icon = entry.icon;
            return (
              <MenuSub key={entry.testId}>
                <MenuSubTrigger
                  icon={<Icon size={ICON_SIZE.sm} />}
                  hint={entry.hint}
                  data-testid={entry.testId}
                >
                  {entry.label}
                </MenuSubTrigger>
                <MenuSubContent sideOffset={4} data-testid={`${entry.testId}-submenu`}>
                  {entry.items.map((item) => (
                    <TabMenuItemRow key={item.testId} entry={item} />
                  ))}
                  {entry.content}
                </MenuSubContent>
              </MenuSub>
            );
          }
        }
      })}
    </>
  );
}
