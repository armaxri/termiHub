import { ChevronDown, Plus } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
// The menu by path, as one: the rows render with the real menu primitives even
// where a test stubs the ui barrel.
import { DropdownMenuContent, DropdownMenuRoot, DropdownMenuTrigger } from "@/components/ui/Menu";
import { MenuEntries } from "@/components/ui/ResponsiveToolbar";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useKeepFocusFromMenuItem } from "@/components/ui/useKeepFocusFromMenuItem";
import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";
import { useAppStore } from "@/store/appStore";
import { refreshLocalShellSources, useLocalShellChoices } from "@/store/localShellChoices";
import { shellChoiceMenuEntries } from "./shellChoiceMenu";
import { TERMINAL_MENU_EDGE_PADDING } from "./TerminalToolbarMore";
import "./NewTerminalSplitButton.css";

/** The accessible name and tooltip of the "▾" half. */
export const SHELL_MENU_LABEL = "New terminal with another shell";

/** Props for {@link NewTerminalSplitButton}. */
export interface NewTerminalSplitButtonProps {
  /** The "+" half's tooltip and accessible name, with its shortcut. */
  title: string;
  /** Opens a terminal with the default shell. */
  onNewTerminal: () => void;
  /**
   * The main half's visible label. Without one it is the tab bar's icon-only
   * "+"; with one, a labelled button, as the empty window and empty panel show
   * it (#9035).
   */
  label?: string;
  /** The look of both halves; the tab bar's is `ghost`. */
  variant?: "ghost" | "primary" | "secondary";
  /** The panel a chosen shell opens in; without one, the active panel. */
  panelId?: string;
  /**
   * Test ids: the main half is `<testIdPrefix>`, the others
   * `<testIdPrefix>-group`, `-divider`, `-menu` and `-menu-content`.
   */
  testIdPrefix?: string;
  /** The menu rows' test id prefix, see {@link shellChoiceMenuEntries}. */
  rowTestIdPrefix?: string;
}

/**
 * The split new-terminal control (#8845): the main half opens the default
 * shell, as before; "▾" lists the local shell choices — the detected shells,
 * then the WSL distributions — with the default marked, and opens the chosen
 * one in the active panel (or `panelId`). The rows are
 * {@link shellChoiceMenuEntries}, the same as under the Connections sidebar's
 * New ▾ ▸ New terminal, including the disabled row an empty list shows (#8979)
 * and the closing "Choose default shell…" (#9035).
 *
 * The tab bar shows it as an icon-only "+": the "▾" keeps the 24px compact
 * floor and sits apart from "+" behind a hairline divider. The empty window
 * and the empty panel show the same control with a visible label and their
 * own button look, the two halves joined (#9035): one action, one look.
 */
export function NewTerminalSplitButton({
  title,
  onNewTerminal,
  label,
  variant = "ghost",
  panelId,
  testIdPrefix = "terminal-view-new-terminal",
  rowTestIdPrefix = "terminal-view-shell",
}: NewTerminalSplitButtonProps) {
  const addLocalShellTab = useAppStore((s) => s.addLocalShellTab);
  const choices = useLocalShellChoices();
  const menu = useKeepFocusFromMenuItem();
  const entries = shellChoiceMenuEntries(
    choices,
    (choice) =>
      addLocalShellTab(
        panelId === undefined ? { shell: choice.shell } : { shell: choice.shell, panelId }
      ),
    rowTestIdPrefix
  );
  const labelled = label !== undefined;

  return (
    <div
      className={
        labelled
          ? "terminal-view__split-button new-terminal-split--labelled"
          : "terminal-view__split-button"
      }
      data-testid={`${testIdPrefix}-group`}
    >
      {labelled ? (
        <Button
          variant={variant}
          size="sm"
          className="new-terminal-split__main"
          icon={<FIRST_STEP_ACTIONS.newTerminal.icon size={ICON_SIZE.sm} />}
          onClick={onNewTerminal}
          aria-label={title}
          data-testid={testIdPrefix}
        >
          {label}
        </Button>
      ) : (
        <Tooltip content={title} side="bottom">
          <Button
            variant={variant}
            size="sm"
            iconOnly
            icon={<Plus size={ICON_SIZE.md} />}
            onClick={onNewTerminal}
            aria-label={title}
            data-icon="plus"
            data-testid={testIdPrefix}
          />
        </Tooltip>
      )}
      {!labelled && (
        <span
          className="terminal-view__split-button-divider"
          aria-hidden="true"
          data-testid={`${testIdPrefix}-divider`}
        />
      )}
      <DropdownMenuRoot
        onOpenChange={(open) => {
          // A shell installed since the last look shows up.
          if (open) refreshLocalShellSources();
        }}
      >
        <Tooltip content={SHELL_MENU_LABEL} side="bottom">
          <DropdownMenuTrigger asChild>
            <Button
              variant={variant}
              size="sm"
              iconOnly
              className={
                labelled
                  ? "terminal-view__split-button-menu new-terminal-split__menu"
                  : "terminal-view__split-button-menu"
              }
              icon={<ChevronDown size={ICON_SIZE.sm} />}
              aria-label={SHELL_MENU_LABEL}
              data-testid={`${testIdPrefix}-menu`}
            />
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent
          align="start"
          side="bottom"
          sideOffset={4}
          collisionPadding={TERMINAL_MENU_EDGE_PADDING}
          onCloseAutoFocus={menu.onCloseAutoFocus}
          data-testid={`${testIdPrefix}-menu-content`}
        >
          <MenuEntries entries={entries} select={menu.select} />
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </div>
  );
}
