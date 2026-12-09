import { useEffect, type ReactNode } from "react";
import {
  Check,
  CornerDownLeft,
  Gauge,
  Keyboard,
  OctagonPause,
  Plug,
  RotateCcw,
  ToggleRight,
} from "lucide-react";
import {
  MenuCheckboxItem,
  MenuItem,
  MenuItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { SerialBaudRateRows } from "./SerialBaudRateRows";
import { SerialLineEndingRows } from "./SerialLineEndingRows";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { resolveLineEnding } from "@/utils/lineEndings";
import { lineEndingShortLabel } from "@/services/serialLineEnding";
import { toggleLocalEcho, useLocalEcho } from "@/services/serialLocalEcho";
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
 * reports one it can switch. A "Local echo" checkbox row and a "Line ending"
 * submenu (#7110) set how the tab shows and sends what is typed. Rendered only
 * while its menu is open, so each opening re-reads the line levels.
 */
export function SerialLineMenuItems({ tab, rowIcon, testIdPrefix }: SerialLineMenuItemsProps) {
  const state = useSerialLineStore((s) => s.states[tab.sessionId]);
  const localEcho = useLocalEcho(tab.id);
  const tabEnding = useAppStore((s) => s.tabTerminalOptions[tab.id]?.lineEnding);
  const lineEnding = resolveLineEnding(tabEnding, useProjectedSettings().defaultLineEnding);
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
      <MenuCheckboxItem
        icon={icon(<Keyboard size={ICON_SIZE.sm} />, true)}
        shortcut={getActionAccelerator("serial-toggle-local-echo")}
        checked={localEcho}
        title={t("serialLine.localEcho.hint")}
        onSelect={() => toggleLocalEcho(tab.id)}
        data-testid={`${testIdPrefix}-serial-local-echo`}
      >
        {tick}
        {t("serialLine.localEcho")}
      </MenuCheckboxItem>
      <MenuSub>
        <MenuSubTrigger
          icon={icon(<CornerDownLeft size={ICON_SIZE.sm} />, false)}
          data-testid={`${testIdPrefix}-serial-line-ending`}
        >
          {tf("serialLine.lineEnding.current", { ending: lineEndingShortLabel(lineEnding) })}
        </MenuSubTrigger>
        <MenuSubContent data-testid={`${testIdPrefix}-serial-line-ending-menu`}>
          <SerialLineEndingRows
            tabId={tab.id}
            liveEnding={lineEnding}
            testIdPrefix={testIdPrefix}
          />
        </MenuSubContent>
      </MenuSub>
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
