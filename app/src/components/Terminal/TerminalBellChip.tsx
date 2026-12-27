import { t } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useTerminalBellRinging } from "./terminalBell";
import "./TerminalBellChip.css";

interface TerminalBellChipProps {
  tabId: string;
}

/**
 * The shown terminal's bell as a still chip in its corner stack (#9458): the
 * bell mark's glyph and "Bell", for as long as the terminal flashes
 * (`terminalBell.ts`). It is in the DOM for every flash, but drawn only under
 * reduced motion and in forced colours (TerminalBellChip.css), where the
 * fading wash of the surface is still or gone. It never takes focus or
 * pointer events; a screen reader hears the bell from the announcer instead,
 * so the chip is hidden from it.
 */
export function TerminalBellChip({ tabId }: TerminalBellChipProps) {
  const ringing = useTerminalBellRinging(tabId);
  if (!ringing) return null;
  const Icon = MEANING_ICONS.terminalBell;
  return (
    <div className="terminal-bell-chip" aria-hidden="true" data-testid="terminal-bell-chip">
      <Icon size={ICON_SIZE.sm} aria-hidden />
      {t("terminal.bell.chip")}
    </div>
  );
}
