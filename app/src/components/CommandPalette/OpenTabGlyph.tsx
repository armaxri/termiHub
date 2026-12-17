import { nonTerminalTabIcon } from "@/components/Terminal/Tab";
import { TabConnectionIcon } from "@/components/Terminal/TabConnectionIcon";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { TerminalTab } from "@/types/terminal";

/** Props of {@link OpenTabGlyph}. */
export interface OpenTabGlyphProps {
  tab: TerminalTab;
}

/**
 * An open tab's glyph in the palette (#7930): the one its tab strip shows, so
 * a session looks the same in both places.
 */
export function OpenTabGlyph({ tab }: OpenTabGlyphProps) {
  const Icon = nonTerminalTabIcon(tab.contentType, tab.networkDiagnosticMeta?.tool);
  return Icon ? <Icon size={ICON_SIZE.md} /> : <TabConnectionIcon tab={tab} size={ICON_SIZE.md} />;
}
