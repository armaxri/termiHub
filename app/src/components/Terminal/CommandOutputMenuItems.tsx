import { MenuSeparator } from "@/components/ui";
import { actionMenuEntry } from "@/services/actionLabel";
import { commandIcon } from "@/services/commandIcons";
import { getCommandMarkTracker, NO_COMMAND_MARKS_REASON } from "@/services/commandMarks";
import { TabMenuItemRow } from "./TabMenuItemRow";

/** The last command's rows: test id, palette action and the event that runs it. */
const ROWS = [
  {
    testId: "tab-context-copy-last-output",
    action: "copy-last-command-output",
    event: "termihub:copy-last-command-output",
  },
  {
    testId: "tab-context-select-last-output",
    action: "select-last-command-output",
    event: "termihub:select-last-command-output",
  },
] as const;

/** Props for {@link CommandOutputMenuItems}. */
export interface CommandOutputMenuItemsProps {
  /** The terminal tab the rows act on. */
  tabId: string;
}

/**
 * The Output submenu's last-command rows (#9862): Copy last command output
 * and Select last command output, named and keyed as in the palette and run
 * through the same events as its entries and keys. Off, saying how to get
 * marks, while the tab's shell sends none. Rendered only while the submenu is
 * open, so it reads the tab's marks then.
 */
export function CommandOutputMenuItems({ tabId }: CommandOutputMenuItemsProps) {
  const hasMarks = getCommandMarkTracker(tabId)?.hasMarks() ?? false;
  return (
    <>
      <MenuSeparator />
      {ROWS.map(({ testId, action, event }) => (
        <TabMenuItemRow
          key={testId}
          entry={{
            kind: "item",
            testId,
            icon: commandIcon(action),
            ...actionMenuEntry(action),
            disabledReason: hasMarks ? null : NO_COMMAND_MARKS_REASON,
            onSelect: () => window.dispatchEvent(new CustomEvent(event, { detail: { tabId } })),
          }}
        />
      ))}
    </>
  );
}
