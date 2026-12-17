import type React from "react";
import { Power, RefreshCw } from "lucide-react";
import { DeleteMenuItem, MenuItem, RowMenu, StatusDot } from "@/components/ui";
import { SidebarListItem } from "@/components/SidebarListItem";
import { rowTooltipDescription } from "@/components/SidebarListItem/rowTooltip";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { tf } from "@/i18n/catalog";
import type { InstalledPlugin } from "@/types/plugin";
import {
  pluginDisplayState,
  pluginDotLabel,
  pluginDotState,
  pluginDotTone,
  pluginRowMarker,
  pluginRowTooltip,
  pluginTypeIcon,
  pluginTypeName,
} from "./pluginPresentation";

/** Props of {@link PluginRow}. */
export interface PluginRowProps {
  plugin: InstalledPlugin;
  /** Whether frontend plugins may run: a held-back plugin reads "Not running". */
  frontendPluginsEnabled: boolean;
  /** The plugin's detail panel is the one shown. */
  selected: boolean;
  /** The names of the listed plugins, so a cut name keeps what tells it apart. */
  siblings: readonly string[];
  /** An update is available for it (amber dot, #6901). */
  updateAvailable: boolean;
  /** Its last update check failed (red dot, #7160). */
  updateCheckFailed: boolean;
  /** Show its detail panel (click, Enter). */
  onSelect: (plugin: InstalledPlugin) => void;
  onEnable: (plugin: InstalledPlugin) => void;
  onDisable: (plugin: InstalledPlugin) => void;
  /** Check it for an update (and show its detail panel, which says the outcome). */
  onCheckUpdate: (plugin: InstalledPlugin) => void;
  /** Start the uninstall, which asks first (Delete). */
  onUninstall: (plugin: InstalledPlugin) => void;
  /** Roving-tabindex ref wiring the row into the list's keyboard navigation. */
  rowRef?: (el: HTMLDivElement | null) => void;
  /** Roving-tabindex row props (role, tabIndex, aria-level, onFocus). */
  rowProps?: React.HTMLAttributes<HTMLDivElement>;
}

/**
 * One installed plugin in the Plugins sidebar (#1997): a state dot (green
 * enabled / grey disabled / red error / hollow ring not running, #6922), a type
 * icon, its name and description, the update dots and a marker when the state
 * needs attention. The dot and the icon name themselves (#5931); version,
 * author and id are in the tooltip. Its actions are in the one row menu
 * (#7967), opened by right-click, "…" and Shift+F10: Enable or Disable, Check
 * for update, and Uninstall… last. Enter and a click show its detail panel;
 * Delete uninstalls. A plugin's name is its manifest's, so there is no Rename.
 */
export function PluginRow({
  plugin,
  frontendPluginsEnabled,
  selected,
  siblings,
  updateAvailable,
  updateCheckFailed,
  onSelect,
  onEnable,
  onDisable,
  onCheckUpdate,
  onUninstall,
  rowRef,
  rowProps,
}: PluginRowProps) {
  const { manifest } = plugin;
  const id = manifest.id;
  const state = pluginDisplayState(plugin, frontendPluginsEnabled);
  const dot = pluginDotState(state);
  const TypeIcon = pluginTypeIcon(manifest.extensions);
  const typeName = pluginTypeName(manifest.extensions);
  const dotLabel = pluginDotLabel(state);
  const marker = pluginRowMarker(state);
  const tooltip = pluginRowTooltip(manifest);
  const description = manifest.description.trim();
  // Switched on, even while a switch or trust step holds it back (#6922).
  const enabled = plugin.state === "active";
  const enableWord = dot === "error" ? "Retry" : "Enable";

  const menu = (
    <>
      <MenuItem
        icon={<Power size={ICON_SIZE.sm} />}
        onSelect={() => (enabled ? onDisable(plugin) : onEnable(plugin))}
        // A manifest that no longer validates can never be enabled (#4392).
        disabled={!enabled && plugin.invalidManifest === true}
        data-testid={`plugin-menu-${enabled ? "disable" : "enable"}-${id}`}
      >
        {enabled ? "Disable" : enableWord}
      </MenuItem>
      <MenuItem
        icon={<RefreshCw size={ICON_SIZE.sm} />}
        onSelect={() => onCheckUpdate(plugin)}
        data-testid={`plugin-menu-check-update-${id}`}
      >
        Check for update
      </MenuItem>
      <DeleteMenuItem
        kind="plugin"
        onSelect={() => onUninstall(plugin)}
        testId={`plugin-menu-uninstall-${id}`}
      />
    </>
  );

  return (
    <RowMenu
      items={menu}
      label={tf("rowMenu.more", { name: manifest.name })}
      buttonTestId={`plugin-more-${id}`}
      contextTestId={`plugin-context-menu-${id}`}
    >
      {(more) => (
        <SidebarListItem
          ref={rowRef}
          {...rowProps}
          className={`plugin-row${selected ? " plugin-row--selected" : ""}${
            dot === "disabled" ? " plugin-row--disabled" : ""
          }`}
          testId={`plugin-row-${id}`}
          nameTestId={`plugin-name-${id}`}
          name={manifest.name}
          nameSiblings={siblings}
          selected={selected}
          aria-selected={selected}
          onClick={() => onSelect(plugin)}
          // The description is on the row; the tooltip repeats it in full,
          // then version, author and id (#6342). The row's accessible
          // description carries only what the row does not show.
          tooltip={description ? [description, ...tooltip] : tooltip}
          tooltipTestId={`plugin-tooltip-${id}`}
          aria-description={rowTooltipDescription(tooltip)}
          description={description}
          descriptionTestId={`plugin-description-${id}`}
          status={
            <span className="plugin-row__status">
              {/* #5931: the dot and the type icon say what they mean on hover
                  and to a screen reader. */}
              <StatusDot
                tone={pluginDotTone(dot)}
                hollow={dot === "waiting"}
                label={dotLabel}
                title={dotLabel}
                testId={`plugin-state-dot-${id}`}
              />
              <span
                className="plugin-row__icon"
                role="img"
                aria-label={typeName}
                title={typeName}
                data-testid={`plugin-type-icon-${id}`}
              >
                <TypeIcon aria-hidden="true" />
              </span>
            </span>
          }
          nameSuffix={
            <>
              {updateAvailable && (
                // The same amber dot as every other update (#6901).
                <StatusDot
                  tone="notice"
                  size="sm"
                  className="plugin-row__update"
                  label="Update available"
                  testId={`plugin-update-badge-${id}`}
                />
              )}
              {updateCheckFailed && !updateAvailable && (
                // A failed check is red, like every failure (#6901, #7160).
                <StatusDot
                  tone="error"
                  size="sm"
                  className="plugin-row__update"
                  label="Update check failed"
                  title="Update check failed"
                  testId={`plugin-update-failed-${id}`}
                />
              )}
              {marker && (
                <span
                  className={`plugin-row__marker${
                    dot === "error" ? " plugin-row__marker--error" : ""
                  }`}
                  data-testid={`plugin-marker-${id}`}
                >
                  {marker}
                </span>
              )}
            </>
          }
          actions={more}
        />
      )}
    </RowMenu>
  );
}
