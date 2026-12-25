import { Radio } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useProjectedBroadcast } from "@/store/useProjectedBroadcast";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import { MenuItem, MenuLabel, MenuSeparator } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { StatusBarMenu } from "./StatusBarMenu";

/** Props for {@link BroadcastTargetRows}. */
interface BroadcastTargetRowsProps {
  /** Every participating tab, the source included. */
  targetTabIds: ReadonlySet<string>;
}

/**
 * One row per broadcast target: its tab's name and whether it is connected,
 * so the user sees where typed input goes. Choosing a row shows that tab.
 * Read when the menu opens; the menu is short-lived.
 */
function BroadcastTargetRows({ targetTabIds }: BroadcastTargetRowsProps) {
  const connected = new Set(useAppStore.getState().getBroadcastTargetTabIds());
  const tabs = getAllTabsAcrossGroupTrees().filter((tab) => targetTabIds.has(tab.id));
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  return (
    <>
      {tabs.map((tab) => (
        <MenuItem
          key={tab.id}
          description={connected.has(tab.id) ? "Connected" : "Not connected: input is dropped"}
          onSelect={() => setActiveTab(tab.id, tab.panelId)}
          data-testid={`broadcast-status-target-${tab.id}`}
          data-connected={connected.has(tab.id) ? "true" : "false"}
        >
          {tab.title}
        </MenuItem>
      ))}
    </>
  );
}

/**
 * Status-bar chip for the active broadcast session (#1957, epic #1954).
 *
 * While broadcast is active it shows the mode plus the live target count
 * (`Broadcast (N terminals)`), driven purely off the broadcast store state from
 * the foundation (#1955). Clicking it opens a menu (#8716) that lists the
 * target terminals, connected or not, and offers "Stop broadcast"; a click
 * alone never ends the broadcast.
 *
 * When every target is disconnected the chip becomes a warning
 * (`Broadcast (0/N connected)`): input is silently dropped by the fan-out until
 * a target reconnects, and this is the only surface that tells the user why.
 *
 * Renders nothing when broadcast is inactive, keeping the status bar
 * uncluttered.
 */
export function BroadcastStatus() {
  // Active + membership sourced from the authoritative broadcast region (#2206).
  const broadcast = useProjectedBroadcast();
  const broadcastActive = broadcast.active;
  // Total participating tabs (includes the source).
  const totalTargets = broadcast.targetTabIds.size;
  // Connected subset — the connected-terminal fan-out filter stays on appStore
  // (it needs the live tab/session state) and returns `[]` when the region is
  // inactive; returning a number keeps re-renders limited to real count changes.
  const connectedTargets = useAppStore((s) => s.getBroadcastTargetTabIds().length);
  const stopBroadcast = useAppStore((s) => s.stopBroadcast);

  if (!broadcastActive) return null;

  const isWarning = connectedTargets === 0;
  const label = isWarning
    ? `Broadcast (0/${totalTargets} connected)`
    : `Broadcast (${totalTargets} terminals)`;
  const tooltip = isWarning
    ? "Broadcast is active but no targets are connected: input is dropped until one reconnects. Click to see the targets or stop."
    : "Broadcasting typed input to every target. Click to see the targets or stop.";

  return (
    <StatusBarMenu
      label={tooltip}
      testId="broadcast-status"
      className={`status-bar__item--broadcast${
        isWarning ? " status-bar__item--broadcast-warning" : ""
      }`}
      menuTestId="broadcast-status-menu"
      width="wide"
      value={
        <>
          <Radio size={ICON_SIZE.xs} aria-hidden />
          <span className="status-bar__label">{label}</span>
        </>
      }
    >
      <MenuLabel>Sending typed input to</MenuLabel>
      <BroadcastTargetRows targetTabIds={broadcast.targetTabIds} />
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
