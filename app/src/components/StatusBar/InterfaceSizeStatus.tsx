import { useAppStore } from "@/store/appStore";
import { getActionAccelerator } from "@/services/keybindings";
import { actionLabel } from "@/services/actionLabel";
import { commandIcon } from "@/services/commandIcons";
import { percentToZoom, zoomToPercent } from "@/utils/interfaceZoom";
import {
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTick,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { StatusBarMenu } from "./StatusBarMenu";

/** The zoom glyphs are the command palette's icons for the same actions. */
const ZoomInIcon = commandIcon("zoom-in");
const ZoomOutIcon = commandIcon("zoom-out");
const ZoomResetIcon = commandIcon("zoom-reset");

/** The sizes the menu offers, in percent. */
export const INTERFACE_SIZE_STEPS: readonly number[] = [75, 90, 100, 110, 125, 150, 175, 200];

/**
 * Status-bar chip for the interface size (#6754): "Interface 120 %" while the
 * whole window is resized away from 100 %, so "is it zoomed?" is answerable at
 * a glance and the level shows on every Cmd/Ctrl+Shift + = / - press. Clicking
 * it opens a menu (#8716) with the sizes, the current one ticked, and the
 * increase, decrease and reset actions with their shortcuts; a click alone never
 * changes the size. Renders nothing at 100 %.
 */
export function InterfaceSizeStatus() {
  const zoomLevel = useAppStore((s) => s.zoomLevel);
  const zoomIn = useAppStore((s) => s.zoomIn);
  const zoomOut = useAppStore((s) => s.zoomOut);
  const zoomReset = useAppStore((s) => s.zoomReset);

  if (zoomLevel === 1) return null;

  const percent = zoomToPercent(zoomLevel);
  const description = `Interface size ${percent} %. Click to change or reset it.`;

  return (
    <StatusBarMenu
      label={description}
      testId="interface-size-status"
      menuTestId="interface-size-menu"
      value={
        <>
          <ZoomInIcon size={ICON_SIZE.xs} aria-hidden />
          <span className="status-bar__label">Interface {percent} %</span>
        </>
      }
    >
      <MenuLabel>Interface size</MenuLabel>
      <MenuRadioGroup
        value={String(percent)}
        onValueChange={(value) => useAppStore.setState({ zoomLevel: percentToZoom(Number(value)) })}
      >
        {INTERFACE_SIZE_STEPS.map((step) => (
          <MenuRadioItem
            key={step}
            value={String(step)}
            icon={<MenuTick />}
            data-testid={`interface-size-${step}`}
          >
            {step} %
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
      <MenuSeparator />
      <MenuItem
        icon={<ZoomInIcon size={ICON_SIZE.sm} aria-hidden />}
        shortcut={getActionAccelerator("zoom-in") ?? undefined}
        onSelect={zoomIn}
        data-testid="interface-size-zoom-in"
      >
        {actionLabel("zoom-in")}
      </MenuItem>
      <MenuItem
        icon={<ZoomOutIcon size={ICON_SIZE.sm} aria-hidden />}
        shortcut={getActionAccelerator("zoom-out") ?? undefined}
        onSelect={zoomOut}
        data-testid="interface-size-zoom-out"
      >
        {actionLabel("zoom-out")}
      </MenuItem>
      <MenuItem
        icon={<ZoomResetIcon size={ICON_SIZE.sm} aria-hidden />}
        shortcut={getActionAccelerator("zoom-reset") ?? undefined}
        onSelect={zoomReset}
        data-testid="interface-size-reset"
      >
        {actionLabel("zoom-reset")}
      </MenuItem>
    </StatusBarMenu>
  );
}
