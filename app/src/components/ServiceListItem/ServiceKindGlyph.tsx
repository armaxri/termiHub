import { Link2 } from "lucide-react";
import { serviceKindIcon, serviceKindIconId, type ServiceKindType } from "@/utils/serviceKindIcons";

export interface ServiceKindGlyphProps {
  /** The service's technical kind; unset while it is not known yet. */
  type: ServiceKindType | undefined | null;
  /** A chained hop (#2597): it draws the link instead of its kind. */
  hop?: boolean;
  size: number;
}

/**
 * The glyph of one service (#8198): its kind's, the one its New ▾ entry draws,
 * or the link for a chained hop. A service's row in Services and in Open
 * connections both draw it, tagged with its `data-icon` id.
 */
export function ServiceKindGlyph({ type, hop = false, size }: ServiceKindGlyphProps) {
  if (hop) return <Link2 size={size} aria-hidden="true" data-icon="hop" />;
  const Icon = serviceKindIcon(type);
  return <Icon size={size} aria-hidden="true" data-icon={serviceKindIconId(type)} />;
}
