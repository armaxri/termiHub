import { Check, Save } from "lucide-react";
import {
  MenuItem,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { tf } from "@/i18n/catalog";
import { tabById } from "@/services/serialBaudRate";
import {
  SERIAL_LINE_ENDINGS,
  lineEndingSaveTarget,
  lineEndingShortLabel,
  saveLineEnding,
  switchLineEnding,
} from "@/services/serialLineEnding";
import type { LineEnding } from "@/types/terminal";

/** Props for {@link SerialLineEndingRows}. */
export interface SerialLineEndingRowsProps {
  /** The serial tab. */
  tabId: string;
  /** The ending Enter sends now. */
  liveEnding: LineEnding;
  /** Prefix of each row's `data-testid`. */
  testIdPrefix: string;
}

/**
 * The live line ending rows (#7110): CR, LF and CR+LF as radio rows with the
 * tab's current one ticked, and — once it differs from the saved
 * connection's — "Save the … line ending to the connection". Choosing one
 * switches what Enter sends at once.
 */
export function SerialLineEndingRows({
  tabId,
  liveEnding,
  testIdPrefix,
}: SerialLineEndingRowsProps) {
  // A direct tab saves to its local connection, an agent-hosted one to its
  // agent definition, as the baud rate does (#6945).
  const saveTarget = lineEndingSaveTarget(tabById(tabId));
  return (
    <>
      <MenuRadioGroup
        value={liveEnding}
        onValueChange={(v) => switchLineEnding(tabId, v as LineEnding)}
      >
        {SERIAL_LINE_ENDINGS.map((ending) => (
          <MenuRadioItem
            key={ending}
            value={ending}
            data-testid={`${testIdPrefix}-line-ending-${ending}`}
          >
            <MenuItemIndicator>
              <Check size={ICON_SIZE.sm} />
            </MenuItemIndicator>
            {lineEndingShortLabel(ending)}
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
      {saveTarget && (
        <>
          <MenuSeparator />
          <MenuItem
            icon={<Save size={ICON_SIZE.sm} />}
            onSelect={() => void saveLineEnding(saveTarget)}
            data-testid={`${testIdPrefix}-line-ending-save`}
          >
            {tf("serialLine.lineEnding.save", { ending: lineEndingShortLabel(saveTarget.ending) })}
          </MenuItem>
        </>
      )}
    </>
  );
}
