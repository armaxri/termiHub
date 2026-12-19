import { TabKindGlyph } from "@/components/Terminal/TabKindGlyph";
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
  return <TabKindGlyph tab={tab} size={ICON_SIZE.md} />;
}
