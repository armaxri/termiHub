import { DropdownMenuContent, DropdownMenuRoot, DropdownMenuTrigger } from "@/components/ui";
import { closeCommandMarkMenu, useCommandMarkMenuStore } from "@/services/commandMarkMenu";
import { CommandMarkMenuItems } from "./CommandMarkMenuItems";

/**
 * The menu of a command mark (#9862): Copy output, Select output and Copy
 * command for the command the mark stands for, Go to previous / next command
 * (#10231), then "Exit code 2 · 1.2s".
 *
 * Mounted once in the app; a click or Enter on a mark asks for it through
 * `services/commandMarkMenu`. It is the shared dropdown menu, hung off an
 * empty, fixed anchor over the mark that takes neither the pointer nor the
 * focus. Closing it gives the focus back to the terminal.
 */
export function CommandMarkMenu() {
  const request = useCommandMarkMenuStore((s) => s.request);
  if (!request) return null;
  const { left, top, width, height } = request.anchor;
  return (
    <DropdownMenuRoot
      open
      onOpenChange={(open) => {
        if (!open) closeCommandMarkMenu();
      }}
    >
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden="true"
          tabIndex={-1}
          data-testid="command-mark-menu-anchor"
          style={{ position: "fixed", left, top, width, height, pointerEvents: "none" }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="right"
        align="start"
        data-testid="command-mark-menu"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          request.returnFocus?.focus();
        }}
      >
        <CommandMarkMenuItems
          tracker={request.tracker}
          command={request.command}
          testIdPrefix="command-mark-menu"
          full
        />
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
