import { nonTerminalTabIcon } from "./Tab";
import { TabConnectionIcon } from "./TabConnectionIcon";
import { useServiceTabKind } from "./serviceTabState";
import type { TerminalTab } from "@/types/terminal";

/** Props of {@link TabKindGlyph}. */
export interface TabKindGlyphProps {
  tab: TerminalTab;
  size: number;
  className?: string;
}

/**
 * A tab's glyph wherever the tab shows outside its strip (the tab list, the
 * palette, the drag chip and the zoom overlay): the one its tab draws, so a tab
 * looks the same in every place (#7930, #8198). A service editor's tab draws
 * its service's kind.
 */
export function TabKindGlyph({ tab, size, className }: TabKindGlyphProps) {
  const serviceKind = useServiceTabKind(tab);
  const Icon = nonTerminalTabIcon(
    tab.contentType,
    tab.networkDiagnosticMeta?.tool,
    serviceKind,
    !!tab.agentErrorMeta?.deletedConnection
  );
  return Icon ? (
    <Icon size={size} className={className} aria-hidden />
  ) : (
    <TabConnectionIcon tab={tab} size={size} className={className} />
  );
}
