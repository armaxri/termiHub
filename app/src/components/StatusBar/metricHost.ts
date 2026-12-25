/**
 * The words a status-bar metric is named by (#6421). At narrow widths the host
 * chip is an icon only and "Disk 91%" sits beside it, so each metric names the
 * host it measures in its tooltip and accessible name.
 */

/** How {@link monitorHostLabel} names the machine termiHub runs on. */
const LOCAL_HOST_LABEL = "This computer";

/** `Disk 91%` on `build-server.example.com` → `Disk 91% on build-server.example.com`. */
export function metricOnHost(text: string, host: string | null | undefined): string {
  if (!host) return text;
  return `${text} on ${host === LOCAL_HOST_LABEL ? "this computer" : host}`;
}

/** Connection types whose status chip already names the host (#8717). */
const HOST_NAMING_TABS = new Set(["ssh", "telnet"]);

/**
 * Whether the active tab's own chip already names the monitored host (#8717):
 * an SSH or telnet tab to the same machine. The host-stats item then shows its
 * icon alone, so the bar does not spend its room on the same name twice; the
 * name stays in its tooltip, accessible name and menu title.
 */
export function hostNamedByTab(
  monitorHost: string | null | undefined,
  tabType: string | null | undefined,
  tabHost: string | null | undefined
): boolean {
  if (!monitorHost || !tabType || !tabHost || !HOST_NAMING_TABS.has(tabType)) return false;
  const machine = (host: string) => {
    const trimmed = host.trim();
    return trimmed.slice(trimmed.lastIndexOf("@") + 1).toLowerCase();
  };
  const name = machine(monitorHost);
  return name.length > 0 && name === machine(tabHost);
}
