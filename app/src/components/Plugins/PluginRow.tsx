import type React from "react";
import { AlertTriangle, Power, PowerOff, RefreshCw } from "lucide-react";
import { Button, DeleteMenuItem, MenuItem, StatusDot, Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import { TreeListRow, TreeRowMark, type TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { blockedMark, wordMark } from "@/components/Sidebar/wordMark";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import { t, tf } from "@/i18n/catalog";
import type { InstalledPlugin } from "@/types/plugin";
import {
  pluginCrashed,
  pluginDisplayState,
  pluginDotLabel,
  pluginDotState,
  pluginGateWait,
  pluginGateWaitCopy,
  pluginOffReason,
  pluginRowMarker,
  type PluginDotState,
  pluginRowTooltip,
  pluginTypeIcon,
  pluginTypeName,
} from "./pluginPresentation";

/** Props of {@link PluginRow}. */
export interface PluginRowProps {
  plugin: InstalledPlugin;
  /** Whether frontend plugins may run: a held-back plugin reads "Blocked" (#8200). */
  frontendPluginsEnabled: boolean;
  /**
   * Why the host switched it off ("Disabled after 3 crashes"), from
   * `autoDisabledReason`; `undefined` when the user switched it off (#8176).
   */
  offReason?: string;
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
  /** The list's roving props for the row (ref included). */
  rowProps?: TreeListRowRoving;
}

/**
 * One installed plugin in the Plugins sidebar (#1997), on the shared tree row
 * (#8147): its type icon, its name on one line and at most one mark after it
 * (failed, held back, "Off", an update). The description, type, state,
 * version, author and id are its tooltip and the detail panel. Its actions are in the one row menu
 * (#7967), opened by right-click, "…" and Shift+F10: Switch on or Switch off
 * (as a schedule, #8176), Check for update, and Uninstall… last. An Off
 * plugin's Switch on is also its one hover action. Enter and a click show its
 * detail panel; Delete uninstalls. A plugin's name is its manifest's, so there
 * is no Rename.
 */
export function PluginRow({
  plugin,
  frontendPluginsEnabled,
  offReason,
  selected,
  siblings,
  updateAvailable,
  updateCheckFailed,
  onSelect,
  onEnable,
  onDisable,
  onCheckUpdate,
  onUninstall,
  rowProps,
}: PluginRowProps) {
  const { manifest } = plugin;
  const id = manifest.id;
  const state = pluginDisplayState(plugin, frontendPluginsEnabled);
  const dot = pluginDotState(state);
  const TypeIcon = pluginTypeIcon(manifest.extensions);
  const typeName = pluginTypeName(manifest.extensions);
  const reason = pluginOffReason(offReason);
  const gateWait = pluginGateWait(plugin, frontendPluginsEnabled);
  const crashed = pluginCrashed(state, reason);
  const dotLabel = pluginDotLabel(state, crashed);
  const marker = pluginRowMarker(state, crashed);
  const tooltip = pluginRowTooltip(manifest);
  const description = manifest.description.trim() || null;
  // Switched on, even while a switch or trust step holds it back (#6922).
  const enabled = plugin.state === "active";
  const switchOn = t("plugin.menu.switchOn");
  const enableWord = dot === "error" ? "Retry" : switchOn;
  // A manifest that no longer validates can never be switched on (#4392).
  const canSwitchOn = plugin.invalidManifest !== true;

  const menu = (
    <>
      <MenuItem
        icon={enabled ? <PowerOff size={ICON_SIZE.sm} /> : <Power size={ICON_SIZE.sm} />}
        onSelect={() => (enabled ? onDisable(plugin) : onEnable(plugin))}
        disabled={!enabled && !canSwitchOn}
        data-testid={`plugin-menu-${enabled ? "disable" : "enable"}-${id}`}
      >
        {enabled ? t("plugin.menu.switchOff") : enableWord}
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

  // The row's one hover action (#8176): an Off plugin's Switch on, as a
  // schedule's, the menu's first item. Pointer-only: the menu and the detail
  // panel reach it too. An On plugin needs none; a failed one retries from
  // its menu.
  const action =
    !enabled && dot === "disabled" && canSwitchOn ? (
      <Tooltip content={switchOn} side="top">
        <Button
          variant="ghost"
          size={ROW_ACTION_BUTTON_SIZE}
          iconOnly
          className={`connection-tree__connect ${rowActionsClassName()}`}
          aria-label={tf("plugin.toggle.on", { name: manifest.name })}
          aria-hidden="true"
          tabIndex={-1}
          errorToast={false}
          data-testid={`plugin-switch-on-${id}`}
          icon={<Power size={ROW_ACTION_ICON_SIZE} />}
          onClick={(e) => {
            e.stopPropagation();
            onEnable(plugin);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        />
      </Tooltip>
    ) : undefined;

  const mark = rowMark({
    id,
    dot,
    marker,
    crashed,
    reason,
    held: gateWait ? pluginGateWaitCopy(gateWait, manifest.name).why : undefined,
    updateAvailable,
    updateCheckFailed,
  });
  return (
    <TreeListRow
      menu={menu}
      name={manifest.name}
      siblingNames={siblings}
      icon={
        // #5931: the type icon names itself to a screen reader.
        <span
          className="plugin-row__icon"
          role="img"
          aria-label={typeName}
          data-testid={`plugin-type-icon-${id}`}
        >
          <TypeIcon size={ICON_SIZE.md} aria-hidden="true" />
        </span>
      }
      mark={mark?.node}
      action={action}
      // The description, the type and the state are its tooltip and the detail
      // panel (#8147), then version, author and id (#6342).
      details={[
        description,
        typeName,
        mark ? null : dotLabel,
        ...(mark?.text ? [mark.text] : []),
        updateAvailable && mark?.kind !== "update" ? t("plugin.row.updateAvailable") : null,
        updateCheckFailed && !updateAvailable && mark?.kind !== "updateFailed"
          ? t("plugin.row.updateCheckFailed")
          : null,
        ...tooltip,
      ]}
      ariaLabel={mark ? `${manifest.name}, ${mark.text}` : manifest.name}
      rowProps={rowProps}
      selected={selected}
      indentPx={treeRowPaddingLeft(0)}
      unavailable={dot === "disabled"}
      onClick={() => onSelect(plugin)}
      contextLabel={tf("rowMenu.more", { name: manifest.name })}
      className="plugin-row"
      testId={`plugin-row-${id}`}
      nameTestId={`plugin-name-${id}`}
      moreTestId={`plugin-more-${id}`}
      dataAttributes={{ "data-state": dot }}
    />
  );
}

/** What {@link rowMark} needs. */
interface RowMarkInput {
  id: string;
  dot: PluginDotState;
  marker: string | null;
  /** The host switched it off after it crashed (#8176). */
  crashed: boolean;
  /** Why the host switched it off, in the list's words. */
  reason: string | undefined;
  /** What switch or trust step holds it back, and how to free it (#6922). */
  held: string | undefined;
  updateAvailable: boolean;
  updateCheckFailed: boolean;
}

/** The one mark of a plugin row, what it says, and which it is. */
interface RowMark {
  node: React.ReactNode;
  text: string;
  kind: "state" | "update" | "updateFailed";
}

/**
 * The plugin row's one mark (#8147), the most urgent first: a failure, a
 * plugin a switch holds back, one the host switched off after crashes
 * ("Crashed", in the warning colour, #8176), a switched-off one ("Off"), then an update
 * waiting or a failed update check. An enabled plugin with nothing to say
 * shows none, as a closed connection.
 */
function rowMark({
  id,
  dot,
  marker,
  crashed,
  reason,
  held,
  updateAvailable,
  updateCheckFailed,
}: RowMarkInput): RowMark | null {
  if (marker && dot === "error") {
    return {
      kind: "state",
      text: marker,
      node: (
        <TreeRowMark text={marker} tone="error" testId={`plugin-marker-${id}`}>
          <AlertTriangle size={ICON_SIZE.xs} aria-hidden="true" />
        </TreeRowMark>
      ),
    };
  }
  if (marker && dot === "waiting") {
    // Held back by a switch: the one "Blocked" mark of every list (#8200), not
    // the failure's triangle above in another colour.
    const blocked = blockedMark(held);
    return {
      kind: "state",
      text: blocked.text,
      node: (
        <TreeRowMark
          {...blocked}
          testId={`plugin-marker-${id}`}
          dataAttributes={{ "data-state": "blocked" }}
        />
      ),
    };
  }
  if (marker && crashed) {
    // Not the muted "Off" of a plugin the user switched off (#8176).
    const word = wordMark("plugin.mark.crashed", reason);
    return {
      kind: "state",
      text: word.text,
      node: (
        <TreeRowMark
          {...word}
          tone="warning"
          testId={`plugin-marker-${id}`}
          dataAttributes={{ "data-state": "crashed" }}
        />
      ),
    };
  }
  if (marker) {
    // The word the row shows is what its tooltip and accessible name say (#8163).
    const off = wordMark("treeRow.mark.off", reason);
    return {
      kind: "state",
      text: off.text,
      node: <TreeRowMark {...off} testId={`plugin-marker-${id}`} />,
    };
  }
  if (updateAvailable) {
    const text = t("plugin.row.updateAvailable");
    return {
      kind: "update",
      text,
      node: (
        // The same amber dot as every other update (#6901).
        <TreeRowMark text={text} testId={`plugin-update-badge-${id}`}>
          <StatusDot tone="notice" size="sm" ariaHidden />
        </TreeRowMark>
      ),
    };
  }
  if (updateCheckFailed) {
    const text = t("plugin.row.updateCheckFailed");
    return {
      kind: "updateFailed",
      text,
      node: (
        // A failed check is red, like every failure (#6901, #7160).
        <TreeRowMark text={text} tone="error" testId={`plugin-update-failed-${id}`}>
          <StatusDot tone="error" size="sm" ariaHidden />
        </TreeRowMark>
      ),
    };
  }
  return null;
}
