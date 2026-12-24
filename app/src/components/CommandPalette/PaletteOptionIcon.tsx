import { LayoutGrid, Radio, Settings, type LucideIcon } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { ConnectionIcon, ConnectionTypeIcon } from "@/utils/connectionIcons";
import { favoriteDetailsIconConfig } from "@/utils/connectionFavorites";
import { OpenTabGlyph } from "./OpenTabGlyph";
import type { PaletteEntry } from "./paletteEntry";

/** A command row's glyph: its own, or the generic command glyph (#6158). */
function CommandGlyph({ icon: Icon }: { icon?: LucideIcon }) {
  return Icon ? <Icon size={ICON_SIZE.md} /> : <MEANING_ICONS.command size={ICON_SIZE.md} />;
}

/** Props of {@link PaletteOptionIcon}. */
interface PaletteOptionIconProps {
  entry: PaletteEntry;
}

/** A palette row's leading glyph, by the kind of entry. */
export function PaletteOptionIcon({ entry }: PaletteOptionIconProps): React.ReactElement {
  switch (entry.kind) {
    case "command":
      return <CommandGlyph icon={entry.icon} />;
    case "broadcast":
      return <Radio size={ICON_SIZE.md} />;
    case "automation":
    case "broadcast-pick":
      return <MEANING_ICONS.automation size={ICON_SIZE.md} />;
    case "workspace":
      return <LayoutGrid size={ICON_SIZE.md} />;
    case "setting":
      return <Settings size={ICON_SIZE.md} />;
    case "tab":
      return <OpenTabGlyph tab={entry.place.tab} />;
    case "agent":
      // The server glyph of the agent's row (#8516).
      return <ConnectionTypeIcon type="remote" size={ICON_SIZE.md} aria-hidden />;
    case "agent-favorite":
    case "agent-connection":
      return (
        <ConnectionIcon
          config={favoriteDetailsIconConfig(entry.details)}
          customIcon={entry.details.icon}
          iconColor={entry.details.iconColor}
          iconEmoji={entry.details.iconEmoji}
          size={ICON_SIZE.md}
        />
      );
    case "connection":
      return (
        <ConnectionIcon
          config={entry.connection.config}
          customIcon={entry.connection.icon}
          iconColor={entry.connection.iconColor}
          iconEmoji={entry.connection.iconEmoji}
          size={ICON_SIZE.md}
        />
      );
  }
}
