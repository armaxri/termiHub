import { ChevronDown, Plus } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
// The menu by path, as one: the rows render with the real menu primitives even
// where a test stubs the ui barrel.
import { DropdownMenuContent, DropdownMenuRoot, DropdownMenuTrigger } from "@/components/ui/Menu";
import { MenuEntries } from "@/components/ui/ResponsiveToolbar";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useKeepFocusFromMenuItem } from "@/components/ui/useKeepFocusFromMenuItem";
import { useAppStore } from "@/store/appStore";
import { refreshLocalShellSources, useLocalShellChoices } from "@/store/localShellChoices";
import { shellChoiceMenuEntries } from "./shellChoiceMenu";
import { TERMINAL_MENU_EDGE_PADDING } from "./TerminalToolbarMore";

/** The accessible name and tooltip of the "▾" half. */
export const SHELL_MENU_LABEL = "New terminal with another shell";

/** Props for {@link NewTerminalSplitButton}. */
export interface NewTerminalSplitButtonProps {
  /** The "+" half's tooltip and accessible name, with its shortcut. */
  title: string;
  /** Opens a terminal with the default shell. */
  onNewTerminal: () => void;
}

/**
 * The tab bar's split new-terminal control (#8845): "+" opens the default
 * shell, as before; "▾" lists the local shell choices — the detected shells,
 * then the WSL distributions — with the default marked, and opens the chosen
 * one in the active panel. The rows are {@link shellChoiceMenuEntries}, the
 * same as under the Connections sidebar's New ▾ ▸ New terminal, including
 * the disabled row an empty list shows (#8979). The "▾" keeps the 24px
 * compact floor and sits apart from "+" behind a hairline divider.
 */
export function NewTerminalSplitButton({ title, onNewTerminal }: NewTerminalSplitButtonProps) {
  const addLocalShellTab = useAppStore((s) => s.addLocalShellTab);
  const choices = useLocalShellChoices();
  const menu = useKeepFocusFromMenuItem();
  const entries = shellChoiceMenuEntries(
    choices,
    (choice) => addLocalShellTab({ shell: choice.shell }),
    "terminal-view-shell"
  );

  return (
    <div className="terminal-view__split-button" data-testid="terminal-view-new-terminal-group">
      <Tooltip content={title} side="bottom">
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<Plus size={ICON_SIZE.md} />}
          onClick={onNewTerminal}
          aria-label={title}
          data-icon="plus"
          data-testid="terminal-view-new-terminal"
        />
      </Tooltip>
      <span
        className="terminal-view__split-button-divider"
        aria-hidden="true"
        data-testid="terminal-view-new-terminal-divider"
      />
      <DropdownMenuRoot
        onOpenChange={(open) => {
          // A shell installed since the last look shows up.
          if (open) refreshLocalShellSources();
        }}
      >
        <Tooltip content={SHELL_MENU_LABEL} side="bottom">
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              className="terminal-view__split-button-menu"
              icon={<ChevronDown size={ICON_SIZE.sm} />}
              aria-label={SHELL_MENU_LABEL}
              data-testid="terminal-view-new-terminal-menu"
            />
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent
          align="start"
          side="bottom"
          sideOffset={4}
          collisionPadding={TERMINAL_MENU_EDGE_PADDING}
          onCloseAutoFocus={menu.onCloseAutoFocus}
          data-testid="terminal-view-new-terminal-menu-content"
        >
          <MenuEntries entries={entries} select={menu.select} />
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </div>
  );
}
