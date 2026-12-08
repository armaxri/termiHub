import { Check, Pencil, Save } from "lucide-react";
import {
  MenuItem,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { COMMON_BAUD_RATES } from "@/services/serialLine";
import {
  saveBaudRateToConnection,
  switchBaudRate,
  tabById,
  unsavedBaudRate,
  useBaudRatePrompt,
  type SerialTabRef,
} from "@/services/serialBaudRate";

/** Props for {@link SerialBaudRateRows}. */
export interface SerialBaudRateRowsProps {
  /** The serial tab and its session. */
  tab: SerialTabRef;
  /** The rate the port runs at now. */
  liveRate: number;
  /** Prefix of each row's `data-testid`. */
  testIdPrefix: string;
}

/** The rates to list: the common ones, plus a custom live rate in its place. */
function listedRates(liveRate: number): number[] {
  return COMMON_BAUD_RATES.includes(liveRate)
    ? [...COMMON_BAUD_RATES]
    : [...COMMON_BAUD_RATES, liveRate].sort((a, b) => a - b);
}

/**
 * The live baud rate rows (#6931): every common rate as a radio row with the
 * port's current one ticked, "Custom rate…" for any other, and — once the
 * rate differs from the saved connection's — "Save … baud to the
 * connection". Choosing a rate reconfigures the open port in place.
 */
export function SerialBaudRateRows({ tab, liveRate, testIdPrefix }: SerialBaudRateRowsProps) {
  const openPrompt = useBaudRatePrompt((s) => s.open);
  const fullTab = tabById(tab.id);
  const connectionId = fullTab?.connectionId;
  const unsaved = unsavedBaudRate(fullTab, liveRate);
  return (
    <>
      <MenuRadioGroup
        value={String(liveRate)}
        onValueChange={(v) => void switchBaudRate(tab, Number(v))}
      >
        {listedRates(liveRate).map((rate) => (
          <MenuRadioItem
            key={rate}
            value={String(rate)}
            data-testid={`${testIdPrefix}-baud-${rate}`}
          >
            <MenuItemIndicator>
              <Check size={ICON_SIZE.sm} />
            </MenuItemIndicator>
            {rate}
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
      <MenuSeparator />
      <MenuItem
        icon={<Pencil size={ICON_SIZE.sm} />}
        onSelect={() => openPrompt(tab)}
        data-testid={`${testIdPrefix}-baud-custom`}
      >
        {t("serialLine.baudRate.custom")}
      </MenuItem>
      {unsaved !== undefined && connectionId && (
        <MenuItem
          icon={<Save size={ICON_SIZE.sm} />}
          onSelect={() => void saveBaudRateToConnection(connectionId, unsaved)}
          data-testid={`${testIdPrefix}-baud-save`}
        >
          {tf("serialLine.baudRate.save", { rate: unsaved })}
        </MenuItem>
      )}
    </>
  );
}
