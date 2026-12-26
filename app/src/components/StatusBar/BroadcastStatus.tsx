import { Radio } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useBroadcastRoles, type BroadcastRolesView } from "@/store/useBroadcastRoles";
import { BroadcastTargetRow } from "@/components/Terminal/BroadcastTargetRow";
import { broadcastPill, broadcastScopeLabel, broadcastTypeLabel } from "@/utils/broadcastRole";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import { MenuItem, MenuLabel, MenuSeparator } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { StatusBarMenu } from "./StatusBarMenu";

/**
 * One row per broadcast member, the source first (#9114), each with the shared
 * role badge and what its role means for typed input. Choosing a row shows
 * that tab. Read when the menu opens; the menu is short-lived.
 */
function BroadcastTargetRows({ roles }: { roles: BroadcastRolesView }) {
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const tabs = getAllTabsAcrossGroupTrees()
    .filter((tab) => roles.targetTabIds.has(tab.id) || tab.id === roles.sourceTabId)
    .sort((a, b) => Number(b.id === roles.sourceTabId) - Number(a.id === roles.sourceTabId));
  return (
    <>
      {tabs.map((tab) => (
        <BroadcastTargetRow
          key={tab.id}
          tabId={tab.id}
          title={tab.title}
          typeLabel={broadcastTypeLabel(tab.connectionType)}
          cue={roles.cueOf(tab.id)}
          onSelect={() => setActiveTab(tab.id, tab.panelId)}
        />
      ))}
    </>
  );
}

/**
 * Status-bar chip for the active broadcast session (#1957, epic #1954).
 *
 * While broadcast is active it shows the mode plus its reach, from the shared
 * broadcast roles (#9114): `Broadcast (N terminals)` when every member is
 * connected, `Broadcast (2/4 connected)` in the warning tone when some are not
 * (the fan-out skips them), and `Broadcast (0/N connected)` in the error tone
 * when none is. Clicking it opens a menu (#8716) that names the scope (Custom
 * once a member was added or removed by hand, #9165), lists the members, the
 * source first, and offers "Stop broadcast"; a click alone never ends the
 * broadcast.
 *
 * Renders nothing when broadcast is inactive, keeping the status bar
 * uncluttered.
 */
export function BroadcastStatus() {
  const roles = useBroadcastRoles();
  const stopBroadcast = useAppStore((s) => s.stopBroadcast);

  if (!roles.active) return null;

  const pill = broadcastPill(roles.reach);
  const toneClass =
    pill.tone === "none"
      ? " status-bar__item--broadcast-warning"
      : pill.tone === "partial"
        ? " status-bar__item--broadcast-partial"
        : "";

  return (
    <StatusBarMenu
      label={pill.tooltip}
      testId="broadcast-status"
      className={`status-bar__item--broadcast${toneClass}`}
      menuTestId="broadcast-status-menu"
      width="wide"
      value={
        <>
          <Radio size={ICON_SIZE.xs} aria-hidden />
          <span className="status-bar__label">{pill.label}</span>
        </>
      }
    >
      <MenuLabel className="ui-menu__label--note" data-testid="broadcast-status-scope">
        {broadcastScopeLabel(roles.scope)}
      </MenuLabel>
      <MenuLabel>Sending typed input to</MenuLabel>
      <BroadcastTargetRows roles={roles} />
      <MenuSeparator />
      <MenuItem
        icon={<MEANING_ICONS.stop size={ICON_SIZE.sm} aria-hidden />}
        onSelect={stopBroadcast}
        data-testid="broadcast-status-stop"
      >
        Stop broadcast
      </MenuItem>
    </StatusBarMenu>
  );
}
