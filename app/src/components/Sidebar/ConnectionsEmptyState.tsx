import { Network, Plus } from "lucide-react";
import { EmptyState, SidebarEmptyState, type SidebarEmptyAction } from "@/components/ui";
import { ImportIcon } from "@/components/ui/transferIcons";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useConnectionTypesList } from "@/utils/connectionTypeWords";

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

/** The import route's label on the first-run surfaces (#6578). */
export const IMPORT_FROM_TOOL_LABEL = "Import from another tool…";

/** The backup route's label on the start screen and in the palette (#8535). */
export const RESTORE_FROM_BACKUP_LABEL = "Restore from backup…";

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
   * The main area is showing the empty-window welcome, whose "New connection"
   * is the one primary button on screen (#6578): this card's button steps down
   * to secondary, so the two surfaces never offer two primaries.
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
 * `~/.ssh/config`, MobaXterm and inventory files (#6578). While the main area
 * shows the empty-window welcome, that welcome holds the one primary button.
 *
 * When the sidebar already shows other content (remote agents), the card
 * collapses to one line, so it stops dominating the column. That line carries
 * no link of its own: the header's "New ▾" menu sits right above it (#5848).
 */
export function ConnectionsEmptyState({
  onNewConnection,
  compact = false,
  onImport,
  primaryInWindow = false,
}: ConnectionsEmptyStateProps) {
  const types = useConnectionTypesList();
  if (compact) {
    return (
      <EmptyState
        role={null}
        className="connections-empty--compact"
        data-testid="connections-empty-state"
        // No second "New connection" here (#5848): the header's
        // "New ▾" menu right above is the one place to create from.
        title={COMPACT_EMPTY_TEXT}
      />
    );
  }

  const newConnection: SidebarEmptyAction = {
    label: "New connection",
    icon: <Plus size={ICON_SIZE.sm} />,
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
      primaryAction={primaryInWindow ? undefined : newConnection}
      secondaryAction={primaryInWindow ? newConnection : undefined}
      link={
        onImport && {
          label: IMPORT_FROM_TOOL_LABEL,
          icon: <ImportIcon size={ICON_SIZE.sm} />,
          onClick: onImport,
          testId: "connections-empty-import",
        }
      }
    />
  );
}
