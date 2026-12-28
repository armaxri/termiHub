import type React from "react";
import { Power, PowerOff, RefreshCw, SlidersHorizontal } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button, DeleteMenuItem, MenuItem, MenuSeparator, Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import {
  RowReasonLine,
  RowReasonMenuItems,
  rowReasonDescription,
} from "@/components/Sidebar/RowReasonLine";
import { TreeListRow, TreeRowMark, type TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import { failureMark, updateMark } from "@/components/Sidebar/wordMark";
import { t, tf } from "@/i18n/catalog";
import type { InstalledPlugin } from "@/types/plugin";
import type { SearchHit } from "@/utils/searchHighlight";
import {
  hasSettings,
  pluginCrashed,
  pluginDisplayState,
  pluginDotState,
  pluginGateWait,
  pluginGateWaitCopy,
  pluginOffReason,
  type PluginDisplayState,
  pluginRowTooltip,
  pluginTypeIcon,
  pluginTypeName,
} from "./pluginPresentation";
import { pluginStateMark } from "./pluginStateMark";
import { pluginGateSection, pluginRowReason, type PluginReasonStepId } from "./pluginRowReason";
// The reason line's step buttons and tones (#9055), as a service row's.
import "@/components/ServiceListItem/ServiceListItem.css";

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
  /**
   * The version an available update installs (amber dot, #6901), whose
   * Update to vX… leads its menu (#9307); `null` when none is offered.
   */
  updateVersion: string | null;
  /**
   * Why its last update check failed (the failure mark, #7160, #9307), said
   * in its reason line with Retry; `null` when it did not fail.
   */
  updateCheckError: string | null;
  /** Show its detail panel (click, Enter). */
  onSelect: (plugin: InstalledPlugin) => void;
  onEnable: (plugin: InstalledPlugin) => void;
  onDisable: (plugin: InstalledPlugin) => void;
  /** Check it for an update (and show its detail panel, which says the outcome). */
  onCheckUpdate: (plugin: InstalledPlugin) => void;
  /** Download its available update and open the install dialog (#9307). */
  onUpdate: (plugin: InstalledPlugin) => void;
  /** Open its own settings in Settings ▸ Plugins, as its page's Settings… (#9307). */
  onOpenPluginSettings: (plugin: InstalledPlugin) => void;
  /** Start the uninstall, which asks first (Delete). */
  onUninstall: (plugin: InstalledPlugin) => void;
  /** Open Settings ▸ Plugins at `section`: a blocked plugin's fix (#9055). */
  onOpenSettings: (section: string) => void;
  /** The list's roving props for the row (ref included). */
  rowProps?: TreeListRowRoving;
  /** Why the row matched the search (#8570); nothing while none runs. */
  searchHit?: SearchHit;
}

/**
 * One installed plugin in the Plugins sidebar (#1997), on the shared tree row
 * (#8147): its type icon, its name on one line and at most one mark after it
 * (failed, held back, "Off", an update). A blocked, failed or crashed plugin
 * says why under it, in the shared reason line with the step that fixes it
 * (#9055). The description, type, state word, version, author and id are its
 * tooltip and the detail panel. Its actions are in the one row menu
 * (#7967), opened by right-click, "…" and Shift+F10: Switch on or Switch off
 * (as a schedule, #8176), Update to vX… when an update is offered (as an
 * agent's Update agent…, #9307), Check for update, Settings… for a plugin that
 * declares settings, and Uninstall… last. A failed update check draws the
 * failure mark and says why under the row, with Retry (#9307). An Off
 * plugin's Switch on is also its one hover action. Enter and a click show its
 * detail panel; Delete uninstalls. A plugin's name is its manifest's, so there
 * is no Rename.
 */
/** Why an invalid plugin's Switch on is off (#4392), as its detail panel says. */
const INVALID_MANIFEST_REASON = "This plugin's manifest is invalid, so it cannot be switched on.";

export function PluginRow({
  plugin,
  frontendPluginsEnabled,
  offReason,
  selected,
  siblings,
  updateVersion,
  updateCheckError,
  onSelect,
  onEnable,
  onDisable,
  onCheckUpdate,
  onUpdate,
  onOpenPluginSettings,
  onUninstall,
  onOpenSettings,
  rowProps,
  searchHit,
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
  // Switched on, even while a switch or trust step holds it back (#6922).
  const enabled = plugin.state === "active";
  const switchOn = t("plugin.menu.switchOn");
  const enableWord = dot === "error" ? "Retry" : switchOn;
  // A manifest that no longer validates can never be switched on (#4392).
  const canSwitchOn = plugin.invalidManifest !== true;
  const updateAvailable = updateVersion !== null;
  const updateCheckFailed = updateCheckError !== null;
  const mark = rowMark({
    id,
    state,
    crashed,
    reason,
    held: gateWait ? pluginGateWaitCopy(gateWait, manifest.name).why : undefined,
    updateAvailable,
    updateCheckFailed,
  });
  // A failed check says why under the row only while it is the row's mark (#9307).
  const why = pluginRowReason(
    plugin,
    frontendPluginsEnabled,
    offReason,
    mark?.kind === "updateFailed" ? updateCheckError : null
  );
  const takeStep = (step: PluginReasonStepId) => {
    if (step === "retry" || step === "switchOn") onEnable(plugin);
    else if (step === "retryUpdateCheck") onCheckUpdate(plugin);
    else if (step === "details") onSelect(plugin);
    else if (gateWait) onOpenSettings(pluginGateSection(gateWait, id));
  };

  // The line's steps its menu has no item for (#9338): Retry and Switch on
  // are its Switch on, the update check's Retry is Check for update, Show
  // details is the row's own Enter. Only a gate's step to Settings is left; it leads, as the fix.
  const lineOnlySteps = why?.steps.filter((step) => step.id === "openSettings") ?? [];

  const menu = (
    <>
      {lineOnlySteps.length > 0 && (
        <>
          <RowReasonMenuItems
            steps={lineOnlySteps}
            onStep={takeStep}
            testIdOf={(step) => `plugin-menu-step-${step}-${id}`}
          />
          <MenuSeparator />
        </>
      )}
      <MenuItem
        icon={
          enabled ? (
            <PowerOff size={ICON_SIZE.sm} />
          ) : dot === "error" ? (
            <MEANING_ICONS.retry size={ICON_SIZE.sm} />
          ) : (
            <Power size={ICON_SIZE.sm} />
          )
        }
        onSelect={() => (enabled ? onDisable(plugin) : onEnable(plugin))}
        disabledReason={!enabled && !canSwitchOn ? INVALID_MANIFEST_REASON : null}
        data-testid={`plugin-menu-${enabled ? "disable" : "enable"}-${id}`}
      >
        {enabled ? t("plugin.menu.switchOff") : enableWord}
      </MenuItem>
      {updateVersion !== null && (
        // The update's fix first, with the glyph of every update, as an
        // agent's Update agent… (#9307): the detail panel's Download & install….
        <MenuItem
          icon={<MEANING_ICONS.update size={ICON_SIZE.sm} />}
          onSelect={() => onUpdate(plugin)}
          data-testid={`plugin-menu-update-${id}`}
        >
          {tf("plugin.menu.updateTo", { version: updateVersion })}
        </MenuItem>
      )}
      <MenuItem
        icon={<RefreshCw size={ICON_SIZE.sm} />}
        onSelect={() => onCheckUpdate(plugin)}
        data-testid={`plugin-menu-check-update-${id}`}
      >
        Check for update
      </MenuItem>
      {hasSettings(manifest) && (
        // The detail panel's Settings… (#2000, #9307).
        <MenuItem
          icon={<SlidersHorizontal size={ICON_SIZE.sm} />}
          onSelect={() => onOpenPluginSettings(plugin)}
          data-testid={`plugin-menu-settings-${id}`}
        >
          Settings…
        </MenuItem>
      )}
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

  const row = (
    <TreeListRow
      menu={menu}
      name={manifest.name}
      siblingNames={siblings}
      searchHit={searchHit}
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
      // What its mark says, the description, type, version, author and id are
      // its tooltip and the detail panel (#8147, #6342), in the shared recipe (#8199).
      // Under a reason line the tooltip says the state word only, not the
      // reason again (#9055).
      details={pluginRowTooltip(manifest, {
        typeName,
        mark: why && mark?.kind === "state" ? { ...mark, text: mark.label } : mark,
        updateAvailable,
        updateCheckFailed,
      })}
      reason={rowReasonDescription(why)}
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
  if (!why) return row;
  return (
    <>
      {row}
      <RowReasonLine
        reason={why}
        onStep={takeStep}
        // Under a tree row: its menu offers the steps (#9338).
        inTree
        testId={`plugin-reason-${id}`}
        stepsTestId={`plugin-reason-steps-${id}`}
        stepTestId={(step) => `plugin-reason-step-${step}-${id}`}
      />
    </>
  );
}

/** What {@link rowMark} needs. */
interface RowMarkInput {
  id: string;
  /** What the Plugins view shows for it (`waiting` when a gate holds it back). */
  state: PluginDisplayState;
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
  /** The one word it says ("Blocked", "Error"), without the reason. */
  label: string;
  kind: "state" | "update" | "updateFailed";
}

/**
 * The plugin row's one mark (#8147), the most urgent first: a failure, a
 * plugin a switch holds back, one the host switched off after crashes
 * ("Crashed", in the failure colour, #8176, #8286), a switched-off one ("Off"), then an update
 * waiting or a failed update check (the failure mark, #9307). An enabled plugin with nothing to say
 * shows none, as a closed connection.
 */
function rowMark({
  id,
  state,
  crashed,
  reason,
  held,
  updateAvailable,
  updateCheckFailed,
}: RowMarkInput): RowMark | null {
  const stateMark = pluginStateMark(state, { crashed, reason, held });
  if (stateMark) {
    // The same mark the plugin's page draws on its pill (#8227).
    const dataAttributes =
      stateMark.kind === "blocked" || stateMark.kind === "crashed"
        ? { "data-state": stateMark.kind }
        : undefined;
    return {
      kind: "state",
      text: stateMark.mark.text,
      label: stateMark.label,
      node: (
        <TreeRowMark
          {...stateMark.mark}
          testId={`plugin-marker-${id}`}
          dataAttributes={dataAttributes}
        />
      ),
    };
  }
  if (updateAvailable) {
    const text = t("plugin.row.updateAvailable");
    return {
      kind: "update",
      text,
      label: text,
      node: (
        // The same amber dot as every other update (#6901, #8256).
        <TreeRowMark {...updateMark(text)} testId={`plugin-update-badge-${id}`} />
      ),
    };
  }
  if (updateCheckFailed) {
    const text = t("plugin.row.updateCheckFailed");
    return {
      kind: "updateFailed",
      text,
      label: text,
      node: (
        // A failed check is a failure: the failure glyph, so it differs from
        // the amber update dot by more than colour (#7160, #8206, #9307).
        <TreeRowMark {...failureMark(text)} testId={`plugin-update-failed-${id}`} />
      ),
    };
  }
  return null;
}
