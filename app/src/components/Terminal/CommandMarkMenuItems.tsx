import { Copy } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { MenuItem, MenuLabel, MenuSeparator } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { commandIcon } from "@/services/commandIcons";
import {
  formatCommandDuration,
  type CommandMarkTracker,
  type MarkedCommand,
} from "@/services/commandMarks";
import { copyCommandLine, copyCommandOutput } from "./terminalClipboardFeedback";

/** Why Copy output / Select output are off for a command that printed nothing. */
const NO_COMMAND_OUTPUT_REASON = "The command printed nothing";
/** Why Copy command is off when the shell did not mark the typed line. */
const NO_COMMAND_LINE_REASON = "The shell did not mark the command line";

/**
 * The read-only line of a mark's menu (#9862): "Exit code 2 · 1.2s", or just
 * the exit code when the run time was not measured.
 */
function commandOutcomeLine(command: MarkedCommand): string {
  const parts: string[] = [];
  if (command.exitCode !== undefined) parts.push(`Exit code ${command.exitCode}`);
  if (command.durationMs !== undefined && Number.isFinite(command.durationMs)) {
    parts.push(formatCommandDuration(command.durationMs));
  }
  return parts.join(" · ");
}

/** Props for {@link CommandMarkMenuItems}. */
export interface CommandMarkMenuItemsProps {
  /** The tracker of the terminal the command ran in. */
  tracker: CommandMarkTracker;
  /** The command the rows act on. */
  command: MarkedCommand;
  /** Prefix of the rows' test ids (`terminal-context`, `command-mark-menu`). */
  testIdPrefix: string;
  /** The mark's own menu adds Copy command and the outcome line. */
  full?: boolean;
  /**
   * In the Output submenu (#9938) the rows say which output they act on, next
   * to Copy all and the last command's rows: "Copy this command's output".
   */
  inOutputMenu?: boolean;
}

/**
 * The rows that act on one command (#9862): Copy output and Select output,
 * and in the mark's own menu Copy command and "Exit code 2 · 1.2s". The mark's
 * menu and the terminal menu (a right-click inside a marked command) both
 * render them, so they read and behave the same in both. Rendered inside an
 * open menu, so they read the buffer only then.
 */
export function CommandMarkMenuItems({
  tracker,
  command,
  testIdPrefix,
  full = false,
  inOutputMenu = false,
}: CommandMarkMenuItemsProps) {
  const output = tracker.getCommandOutput(command);
  const outputOff = output === null ? NO_COMMAND_OUTPUT_REASON : null;
  const line = full ? tracker.getCommandLine(command) : null;
  const outcome = full ? commandOutcomeLine(command) : "";
  const CopyIcon = commandIcon("copy-last-command-output");
  const SelectIcon = commandIcon("select-last-command-output");
  return (
    <>
      <MenuItem
        icon={<CopyIcon size={ICON_SIZE.sm} />}
        disabledReason={outputOff}
        onSelect={() => void copyCommandOutput(command, output, writeClipboard, "chosen")}
        data-testid={`${testIdPrefix}-copy-output`}
      >
        {inOutputMenu ? "Copy this command's output" : "Copy output"}
      </MenuItem>
      <MenuItem
        icon={<SelectIcon size={ICON_SIZE.sm} />}
        disabledReason={outputOff}
        onSelect={() => tracker.selectCommandOutput(command)}
        data-testid={`${testIdPrefix}-select-output`}
      >
        {inOutputMenu ? "Select this command's output" : "Select output"}
      </MenuItem>
      {full && (
        <MenuItem
          icon={<Copy size={ICON_SIZE.sm} />}
          disabledReason={line === null ? NO_COMMAND_LINE_REASON : null}
          onSelect={() => {
            if (line !== null) void copyCommandLine(line, writeClipboard);
          }}
          data-testid={`${testIdPrefix}-copy-command`}
        >
          Copy command
        </MenuItem>
      )}
      {full && outcome !== "" && (
        <>
          <MenuSeparator />
          <MenuLabel data-testid={`${testIdPrefix}-outcome`}>{outcome}</MenuLabel>
        </>
      )}
    </>
  );
}
