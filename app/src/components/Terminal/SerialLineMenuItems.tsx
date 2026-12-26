import { useEffect } from "react";
import { CornerDownLeft, Gauge, OctagonPause, RotateCcw } from "lucide-react";
import {
  MenuCheckboxItem,
  MenuItem,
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
import { actionLabel } from "@/services/actionLabel";
import {
  BREAK_MS,
  DTR_PULSE_MS,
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
  /** Prefix of each row's `data-testid`. */
  testIdPrefix: string;
}

/**
 * The serial-only section of a terminal menu (#6753): Send serial break, the
 * Assert DTR and Assert RTS checkbox rows showing the current line levels, and
 * Pulse DTR. Each row is named by its action (#8743). RTS is
 * disabled, and says why, while hardware flow control drives it. A
 * "Baud rate" submenu switches the open port's rate (#6931) when the backend
 * reports one it can switch. An "Echo input locally" checkbox row and a "Line ending"
 * submenu (#7110) set how the tab shows and sends what is typed. Rendered only
 * while its menu is open, so each opening re-reads the line levels.
 */
export function SerialLineMenuItems({ tab, testIdPrefix }: SerialLineMenuItemsProps) {
  const state = useSerialLineStore((s) => s.states[tab.sessionId]);
  const localEcho = useLocalEcho(tab.id);
  const tabEnding = useAppStore((s) => s.tabTerminalOptions[tab.id]?.lineEnding);
  const lineEnding = resolveLineEnding(tabEnding, useProjectedSettings().defaultLineEnding);
  useEffect(() => {
    void refreshSerialLineState(tab.sessionId);
  }, [tab.sessionId]);

  const rtsLocked = state?.rtsFlowControlled ?? false;

  return (
    <>
      <MenuSeparator />
      <MenuItem
        icon={<OctagonPause size={ICON_SIZE.sm} />}
        shortcut={getActionAccelerator("serial-send-break")}
        onSelect={() => void runSerialLineAction(tab, { kind: "sendBreak", durationMs: BREAK_MS })}
        data-testid={`${testIdPrefix}-serial-break`}
      >
        {actionLabel("serial-send-break")}
      </MenuItem>
      <MenuCheckboxItem
        shortcut={getActionAccelerator("serial-toggle-dtr")}
        checked={state?.dtr ?? false}
        disabled={!state}
        onSelect={() => void runSerialLineAction(tab, toggleDtrAction(state))}
        data-testid={`${testIdPrefix}-serial-dtr`}
      >
        {actionLabel("serial-toggle-dtr")}
      </MenuCheckboxItem>
      <MenuCheckboxItem
        shortcut={getActionAccelerator("serial-toggle-rts")}
        checked={state?.rts ?? false}
        disabled={!state}
        disabledReason={rtsLocked ? t("serialLine.rtsFlowControlled") : null}
        title={rtsLocked ? t("serialLine.rtsFlowControlled") : undefined}
        hint={rtsLocked ? t("serialLine.rtsFlowControlled") : undefined}
        onSelect={() => void runSerialLineAction(tab, toggleRtsAction(state))}
        data-testid={`${testIdPrefix}-serial-rts`}
      >
        {actionLabel("serial-toggle-rts")}
      </MenuCheckboxItem>
      <MenuItem
        icon={<RotateCcw size={ICON_SIZE.sm} />}
        shortcut={getActionAccelerator("serial-pulse-dtr")}
        onSelect={() =>
          void runSerialLineAction(tab, { kind: "pulseDtr", durationMs: DTR_PULSE_MS })
        }
        data-testid={`${testIdPrefix}-serial-pulse-dtr`}
      >
        {actionLabel("serial-pulse-dtr")}
      </MenuItem>
      <MenuCheckboxItem
        shortcut={getActionAccelerator("serial-toggle-local-echo")}
        checked={localEcho}
        title={t("serialLine.localEcho.hint")}
        onSelect={() => toggleLocalEcho(tab.id)}
        data-testid={`${testIdPrefix}-serial-local-echo`}
      >
        {actionLabel("serial-toggle-local-echo")}
      </MenuCheckboxItem>
      <MenuSub>
        <MenuSubTrigger
          icon={<CornerDownLeft size={ICON_SIZE.sm} />}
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
            icon={<Gauge size={ICON_SIZE.sm} />}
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
