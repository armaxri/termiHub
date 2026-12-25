import { HardDrive } from "lucide-react";
import { useAppStore } from "@/store/appStore";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { StatusBarTip } from "./StatusBarTip";
/**
 * Status bar badge shown when termiHub is running in portable mode.
 * Displays the portable data directory path as a tooltip on hover.
 */
export function PortableBadge() {
  const isPortableMode = useAppStore((s) => s.isPortableMode);
  const portableDataDir = useAppStore((s) => s.portableDataDir);

  if (!isPortableMode) return null;

  return (
    <StatusBarTip
      content={portableDataDir ? `Portable mode — data: ${portableDataDir}` : "Portable mode"}
    >
      <span className="status-bar__item portable-badge" data-testid="portable-badge">
        <HardDrive size={ICON_SIZE.xs} />
        Portable
      </span>
    </StatusBarTip>
  );
}
