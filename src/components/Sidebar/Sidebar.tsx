import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { FileBrowser } from "./FileBrowser";
import { WorkspaceSidebar } from "@/components/WorkspaceSidebar";
import { AutomationSidebar } from "@/components/AutomationSidebar";
import { RecentSessionsSidebar } from "@/components/RecentSessionsSidebar";
import { NetworkToolsSidebar } from "@/components/NetworkTools/NetworkToolsSidebar";
import { ServicesSidebar } from "@/components/ServicesSidebar";
import { PluginManagerView } from "@/components/Plugins";
import { RegionErrorBoundary } from "@/components/CrashScreens/RegionErrorBoundary";
import "./Sidebar.css";

const VIEW_TITLES: Record<string, string> = {
  connections: "Connections",
  files: "File browser",
  services: "Services",
  workspaces: "Workspaces",
  automations: "Automations",
  "network-tools": "Network tools",
  "recent-sessions": "Recent sessions",
  plugins: "Plugins",
};

interface SidebarProps {
  width?: number;
}

export function Sidebar({ width }: SidebarProps) {
  const sidebarView = useAppStore((s) => s.sidebarView);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);

  if (sidebarCollapsed) return null;

  return (
    // Complementary landmark named after the active view (A11Y2-012).
    <aside
      className="sidebar"
      data-testid="sidebar"
      data-view={sidebarView}
      aria-label={VIEW_TITLES[sidebarView] ?? "Sidebar"}
      style={width != null ? { width } : undefined}
    >
      <div className="sidebar__header">
        {/* The view's title, for heading navigation (#6598); its sections are h3. */}
        <h2 className="ui-section-label sidebar__title" data-testid="sidebar-title">
          {VIEW_TITLES[sidebarView]}
        </h2>
      </div>
      <div className="sidebar__content">
        {/* A crash here stays in the sidebar; the panels keep running (#7018).
            Keyed by view, so switching views clears it. */}
        <RegionErrorBoundary
          key={sidebarView}
          title={`The ${VIEW_TITLES[sidebarView] ?? "sidebar"} sidebar crashed`}
          hint="Your sessions and panels are still running."
          keepsFailingHint="This keeps failing: report it, then switch to another sidebar view."
          label={`sidebar ${sidebarView}`}
          testId="sidebar-crash"
        >
          {sidebarView === "connections" && <ConnectionList />}
          {sidebarView === "files" && <FileBrowser />}
          {sidebarView === "services" && <ServicesSidebar />}
          {sidebarView === "workspaces" && <WorkspaceSidebar />}
          {sidebarView === "automations" && <AutomationSidebar />}
          {sidebarView === "recent-sessions" && <RecentSessionsSidebar />}
          {sidebarView === "network-tools" && <NetworkToolsSidebar />}
          {sidebarView === "plugins" && <PluginManagerView />}
        </RegionErrorBoundary>
      </div>
    </aside>
  );
}
