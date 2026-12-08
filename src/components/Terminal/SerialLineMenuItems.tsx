import { useEffect, type ReactNode } from "react";
import { Check, Gauge, OctagonPause, Plug, RotateCcw, ToggleRight } from "lucide-react";
import {
  MenuCheckboxItem,
  MenuItem,
  MenuItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "@/components/ui";
import { tf } from "@/i18n/catalog";
import { SerialBaudRateRows } from "./SerialBaudRateRows";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { getActionAccelerator } from "@/services/keybindings";
import {
  BREAK_MS,
  DTR_PULSE_MS,
  SERIAL_LINE_LABELS,
  refreshSerialLineState,
  runSerialLineAction,
  toggleDtrAction,
  toggleRtsAction,
  useSerialLineStore,
} from "@/services/serialLine";

/** Props for {@link SerialLineMenuItems}. */
export interface SerialLineMenuItemsProps {
  /** The serial tab and its session. */
  tab: { id: string; sessionId: string };
  /**
   * Lays out a row's leading column. The "…" menu passes its tick-column
   * layout; without it a toggle row shows its tick before the icon, as the
   * terminal context menu's Horizontal scrolling row does.
   */
  rowIcon?: (icon: ReactNode, toggle: boolean) => ReactNode;
  /** Prefix of each row's `data-testid`. */
  testIdPrefix: string;
}

/**
 * The serial-only section of a terminal menu (#6753): Send break, DTR and
 * RTS checkbox rows showing the current line levels, and Pulse DTR. RTS is
 * disabled, and says why, while hardware flow control drives it. A
 * "Baud rate" submenu switches the open port's rate (#6931) when the backend
 * reports one it can switch. Rendered only while its menu is open, so each
 * opening re-reads the line levels.
 */
export function SerialLineMenuItems({ tab, rowIcon, testIdPrefix }: SerialLineMenuItemsProps) {
  const state = useSerialLineStore((s) => s.states[tab.sessionId]);
  useEffect(() => {
    void refreshSerialLineState(tab.sessionId);
  }, [tab.sessionId]);

  const rtsLocked = state?.rtsFlowControlled ?? false;
  const icon = (glyph: ReactNode, toggle: boolean) => (rowIcon ? rowIcon(glyph, toggle) : glyph);
  const tick = rowIcon ? null : (
    <MenuItemIndicator>
      <Check size={ICON_SIZE.sm} />
    </MenuItemIndicator>
  );

  return (
    <>
      <MenuSeparator />
      <MenuItem
        icon={icon(<OctagonPause size={ICON_SIZE.sm} />, false)}
        shortcut={getActionAccelerator("serial-send-break")}
        onSelect={() => void runSerialLineAction(tab, { kind: "sendBreak", durationMs: BREAK_MS })}
        data-testid={`${testIdPrefix}-serial-break`}
      >
        {SERIAL_LINE_LABELS.sendBreak()}
      </MenuItem>
      <MenuCheckboxItem
        icon={icon(<Plug size={ICON_SIZE.sm} />, true)}
        shortcut={getActionAccelerator("serial-toggle-dtr")}
        checked={state?.dtr ?? false}
        disabled={!state}
        onSelect={() => void runSerialLineAction(tab, toggleDtrAction(state))}
        data-testid={`${testIdPrefix}-serial-dtr`}
      >
        {tick}
        {SERIAL_LINE_LABELS.dtr()}
      </MenuCheckboxItem>
      <MenuCheckboxItem
        icon={icon(<ToggleRight size={ICON_SIZE.sm} />, true)}
        shortcut={getActionAccelerator("serial-toggle-rts")}
        checked={state?.rts ?? false}
        disabled={!state || rtsLocked}
        title={rtsLocked ? SERIAL_LINE_LABELS.rtsFlowControlled() : undefined}
        hint={rtsLocked ? SERIAL_LINE_LABELS.rtsFlowControlled() : undefined}
        onSelect={() => void runSerialLineAction(tab, toggleRtsAction(state))}
        data-testid={`${testIdPrefix}-serial-rts`}
      >
        {tick}
        {SERIAL_LINE_LABELS.rts()}
      </MenuCheckboxItem>
      <MenuItem
        icon={icon(<RotateCcw size={ICON_SIZE.sm} />, false)}
        shortcut={getActionAccelerator("serial-pulse-dtr")}
        onSelect={() =>
          void runSerialLineAction(tab, { kind: "pulseDtr", durationMs: DTR_PULSE_MS })
        }
        data-testid={`${testIdPrefix}-serial-pulse-dtr`}
      >
        {SERIAL_LINE_LABELS.pulseDtr()}
      </MenuItem>
      {state?.baudRate != null && (
        <MenuSub>
          <MenuSubTrigger
            icon={icon(<Gauge size={ICON_SIZE.sm} />, false)}
            data-testid={`${testIdPrefix}-serial-baud`}
          >
            {tf("serialLine.baudRate.current", { rate: state.baudRate })}
          </MenuSubTrigger>
          <MenuSubContent data-testid={`${testIdPrefix}-serial-baud-menu`}>
            <SerialBaudRateRows tab={tab} liveRate={state.baudRate} testIdPrefix={testIdPrefix} />
          </MenuSubContent>
        </MenuSub>
      )}
    </>
  );
}
