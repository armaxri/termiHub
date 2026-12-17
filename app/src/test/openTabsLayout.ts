/**
 * A two-group layout with a split panel for the open-tab tests (#7930):
 *
 * - group "Main" (active): a left panel with `local` and `prod` (an SSH tab of
 *   saved connection `c-prod`), and a right panel with `logs`; the left panel
 *   is focused and `local` is its active tab.
 * - group "Lab" (hidden): one panel with `db`, a tab of saved connection `c-db`.
 */
import type { LeafPanel, PanelNode, TabGroup, TerminalTab } from "@/types/terminal";
import { seedLayoutState } from "./layoutState";

/** A terminal tab, optionally of a saved connection. */
export function terminalTab(
  id: string,
  title: string,
  panelId: string,
  connectionId?: string,
  isActive = false
): TerminalTab {
  return {
    id,
    sessionId: null,
    title,
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: { host: `${id}.example.com` } },
    panelId,
    isActive,
    ...(connectionId ? { connectionId } : {}),
  };
}

function leaf(id: string, tabs: TerminalTab[], activeTabId: string): LeafPanel {
  return {
    type: "leaf",
    id,
    tabs: tabs.map((t) => ({ ...t, isActive: t.id === activeTabId })),
    activeTabId,
  };
}

/** Seed the two-group layout described above into the store. */
export function seedTwoGroupLayout(): void {
  const mainRoot: PanelNode = {
    type: "split",
    id: "split-main",
    direction: "horizontal",
    sizes: [50, 50],
    children: [
      leaf(
        "p-left",
        [
          terminalTab("local", "Local shell", "p-left"),
          terminalTab("prod", "prod", "p-left", "c-prod"),
        ],
        "local"
      ),
      leaf("p-right", [terminalTab("logs", "Logs", "p-right")], "logs"),
    ],
  };
  const labRoot: PanelNode = leaf("p-lab", [terminalTab("db", "prod-db", "p-lab", "c-db")], "db");
  const tabGroups: TabGroup[] = [
    { id: "g-main", name: "Main", rootPanel: mainRoot, activePanelId: "p-left" },
    { id: "g-lab", name: "Lab", rootPanel: labRoot, activePanelId: "p-lab" },
  ];
  seedLayoutState({
    tabGroups,
    activeTabGroupId: "g-main",
    rootPanel: mainRoot,
    activePanelId: "p-left",
  });
}
