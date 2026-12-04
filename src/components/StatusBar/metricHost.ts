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
