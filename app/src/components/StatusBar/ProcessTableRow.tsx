import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Copy, Skull } from "lucide-react";
import { MenuItem, MenuSeparator } from "@/components/ui/Menu";
import { RowMenu } from "@/components/ui/RowMenu";
import { useModalPortalContainer } from "@/components/ui/Modal";
import { toast } from "@/components/ui/Toast";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_FOCUS_CLASS,
  ROW_REVEAL_CLASS,
  rowActionsClassName,
} from "@/components/ui/rowState";
import type { FlatRovingItemProps } from "@/hooks/useFlatRovingNav";
import { tf } from "@/i18n/catalog";
import type { ProcessInfo } from "@/types/monitoring";
import { agentChangesUnavailableReason } from "@/utils/agentReconnectingGate";
import { StatusBarTip } from "./StatusBarTip";

/** Props for {@link ProcessTableRow}. */
export interface ProcessTableRowProps {
  /** The process the row shows. */
  process: ProcessInfo;
  /** The table's roving-focus props for this row (ref included). */
  rowProps: FlatRovingItemProps<HTMLDivElement>;
  /** The session's agent is reconnecting: it refuses a signal (#7346). */
  signalBlocked: boolean;
  /** Open the signal confirm for this process. */
  onSendSignal: () => void;
}

/** A process as one tab-separated line: PID, name, user, CPU%, MEM%. */
export function processRowText(p: ProcessInfo): string {
  return [p.pid, p.name, p.user, p.cpuPercent.toFixed(1), p.memoryPercent.toFixed(1)]
    .map((cell) => String(cell).replace(/[\t\r\n]+/g, " "))
    .join("\t");
}

/** Put `text` on the clipboard, confirming with `done` or reporting the failure. */
async function copyText(text: string, done: string): Promise<void> {
  try {
    await writeClipboard(text);
  } catch (err) {
    toast.failure({ title: "Couldn't copy", reason: err });
    return;
  }
  // toast-policy: no-in-place-surface — the text is on the clipboard
  toast.success(done);
}

/**
 * One row of the Processes dialog (#10077): the process's values and the
 * shared row menu ("Send signal…", Copy PID, Copy row) on its "…" button,
 * right-click and Shift+F10. No action shows at rest: the "…" is revealed on
 * hover or focus, as in every other list.
 */
export function ProcessTableRow({
  process: p,
  rowProps,
  signalBlocked,
  onSendSignal,
}: ProcessTableRowProps) {
  // The dialog keeps pointer events and focus inside itself: its menus open in it.
  const container = useModalPortalContainer();
  // The row is a table row, not a tree item: keep its own role.
  const { ref, role: _role, "aria-level": _level, ...focusProps } = rowProps;
  const items = (
    <>
      <MenuItem
        icon={<Skull size={ICON_SIZE.sm} />}
        disabledReason={signalBlocked ? agentChangesUnavailableReason() : null}
        onSelect={onSendSignal}
        data-testid={`process-menu-signal-${p.pid}`}
      >
        Send signal…
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        icon={<Copy size={ICON_SIZE.sm} />}
        onSelect={() => void copyText(String(p.pid), "Copied the PID")}
        data-testid={`process-menu-copy-pid-${p.pid}`}
      >
        Copy PID
      </MenuItem>
      <MenuItem
        icon={<Copy size={ICON_SIZE.sm} />}
        onSelect={() => void copyText(processRowText(p), "Copied the row")}
        data-testid={`process-menu-copy-row-${p.pid}`}
      >
        Copy row
      </MenuItem>
    </>
  );
  return (
    <RowMenu
      items={items}
      label={tf("rowMenu.more", { name: p.name })}
      container={container}
      buttonSize={ROW_ACTION_BUTTON_SIZE}
      buttonClassName={rowActionsClassName()}
      buttonTestId={`process-more-${p.pid}`}
      contextTestId={`process-context-menu-${p.pid}`}
      dropdownTestId={`process-dropdown-${p.pid}`}
    >
      {(more) => (
        <div
          ref={ref}
          {...focusProps}
          className={`process-table__row ${ROW_REVEAL_CLASS} ${ROW_FOCUS_CLASS}`}
          role="row"
          aria-label={`${p.name}, pid ${p.pid}`}
          data-testid={`process-row-${p.pid}`}
        >
          <span className="process-table__col process-table__col--pid" role="cell">
            {p.pid}
          </span>
          <StatusBarTip content={p.name}>
            <span className="process-table__col process-table__col--name" role="cell">
              {p.name}
            </span>
          </StatusBarTip>
          <span className="process-table__col process-table__col--user" role="cell">
            {p.user || "—"}
          </span>
          <span className="process-table__col process-table__col--num" role="cell">
            {p.cpuPercent.toFixed(1)}
          </span>
          <span className="process-table__col process-table__col--num" role="cell">
            {p.memoryPercent.toFixed(1)}
          </span>
          <span className="process-table__col process-table__col--action" role="cell">
            {more}
          </span>
        </div>
      )}
    </RowMenu>
  );
}
