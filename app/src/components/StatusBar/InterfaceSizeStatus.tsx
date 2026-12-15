import { ZoomIn } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { getActionAccelerator } from "@/services/keybindings";
import { zoomToPercent } from "@/utils/interfaceZoom";
import { Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

/**
 * Status-bar chip for the interface size (#6754): "Interface 120 %" while the
 * whole window is resized away from 100 %, so "is it zoomed?" is answerable at
 * a glance and the level shows on every Cmd/Ctrl+Shift + = / - press. Clicking
 * it resets to 100 %. Renders nothing at 100 %.
 */
export function InterfaceSizeStatus() {
  const zoomLevel = useAppStore((s) => s.zoomLevel);
  const zoomReset = useAppStore((s) => s.zoomReset);

  if (zoomLevel === 1) return null;

  const percent = zoomToPercent(zoomLevel);
  const shortcut = getActionAccelerator("zoom-reset");
  const description = `Interface size ${percent} %. Reset to 100 %${shortcut ? ` (${shortcut})` : ""}.`;

  return (
    <Tooltip content={description} side="top">
      <button
        className="status-bar__item status-bar__item--interactive"
        aria-label={description}
        data-testid="interface-size-status"
        onClick={zoomReset}
      >
        <ZoomIn size={ICON_SIZE.xs} />
        <span className="status-bar__label">Interface {percent} %</span>
      </button>
    </Tooltip>
  );
}
