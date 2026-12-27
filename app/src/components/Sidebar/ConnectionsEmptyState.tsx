import { Network } from "lucide-react";
import { EmptyState, SidebarEmptyState, type SidebarEmptyAction } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useConnectionTypesList } from "@/utils/connectionTypeWords";
import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";
import { LockedStoreState } from "@/components/Settings/LockedStoreState";
import { useLockedStores } from "@/hooks/useLockedStores";

/**
 * What the Connections area is for (#6579), naming what a connection can be
 * (#6578). `types` is the registry's list as prose ({@link connectionTypesList},
 * #8469), so every type this build can save is named; empty (the registry not
 * loaded yet), the line names none rather than a few.
 */
export function connectionsPurpose(types: string): string {
  return types
    ? `Save your ${types} connections, and open each one again in one click.`
    : "Save the hosts, devices and desktops you connect to, and open each one again in one click.";
}

/** The compact line, which points at the header's "New" menu (#5848). */
export const COMPACT_EMPTY_TEXT = "No saved connections. Add one with “New” above.";

/**
 * Props for {@link ConnectionsEmptyState}.
 */
export interface ConnectionsEmptyStateProps {
  /** Opens the new-connection editor — wired to the same action as the toolbar button. */
  onNewConnection: () => void;
  /**
   * Render a single compact line instead of the first-run card. Set while
   * another sidebar group (Remote agents) has content, so the card does not
   * push that group half-way down the sidebar (#5702).
   */
  compact?: boolean;
  /**
   * Opens Settings ▸ Import & migration ▸ From another tool (#6578). Shown as a
   * link under the button; omitted, the card has no import link.
   */
  onImport?: () => void;
  /**
   * The main area is showing the first-run welcome, which holds the one pitch
   * and the one set of first steps (#6578, #9106): the card collapses to the
   * compact line, so the two surfaces never repeat each other side by side.
   * The full card returns once the window holds a tab.
   */
  primaryInWindow?: boolean;
}

/**
 * First-run zero-state for the Connections panel.
 *
 * A brand-new user lands on the Connections view with no saved connections; this
 * gives them a clear call-to-action to create their first connection instead of a
 * blank pane. It says nothing about experimental features: connections need no
 * switch (#5954).
 *
 * Under the button, "Import from another tool…" leads to the importers for
 * `~/.ssh/config`, MobaXterm and inventory files (#6578).
 *
 * The card collapses to one line when the sidebar already shows other content
 * (remote agents), so it stops dominating the column, and while the main area
 * shows the first-run welcome, which already makes the pitch and offers the
 * first steps (#9106). That line carries no link of its own: the header's
 * "New ▾" menu sits right above it (#5848).
 *
 * When a newer termiHub saved the connections, the list is empty because this
 * version cannot show them, not because there are none: it shows the shared
 * locked state instead, with no create or import offer (#9368).
 */
export function ConnectionsEmptyState({
  onNewConnection,
  compact = false,
  onImport,
  primaryInWindow = false,
}: ConnectionsEmptyStateProps) {
  const types = useConnectionTypesList();
  const locked = useLockedStores().includes("connections");
  if (locked) {
    return <LockedStoreState stores={["connections"]} data-testid="connections-locked" />;
  }
  if (compact || primaryInWindow) {
    return (
      <EmptyState
        className="connections-empty--compact"
        data-testid="connections-empty-state"
        // No second "New connection" here (#5848): the header's
        // "New ▾" menu right above is the one place to create from.
        title={COMPACT_EMPTY_TEXT}
      />
    );
  }

  // One label and glyph with the start screen and the palette (#8537).
  const { newConnection: create, importFromTool } = FIRST_STEP_ACTIONS;
  const newConnection: SidebarEmptyAction = {
    label: create.label,
    icon: <create.icon size={ICON_SIZE.sm} />,
    onClick: onNewConnection,
    testId: "connections-empty-new-connection",
  };

  // The shared sidebar pattern (#6579): the area's icon, title, purpose, button.
  return (
    <SidebarEmptyState
      icon={Network}
      title="No connections yet"
      purpose={connectionsPurpose(types)}
      data-testid="connections-empty-state"
      primaryAction={newConnection}
      link={
        onImport && {
          label: importFromTool.label,
          icon: <importFromTool.icon size={ICON_SIZE.sm} />,
          onClick: onImport,
          testId: "connections-empty-import",
        }
      }
    />
  );
}
