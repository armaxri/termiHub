/**
 * Pure view helpers for the port scanner's results (#6834): the "Show" filter
 * and its default, and grouping rows by host with a per-host open count.
 */

/** Which results the port scanner lists. */
export type PortScanShow = "open" | "all";

/** The fields the view helpers read from one scan result. */
export interface PortScanViewRow {
  host: string;
  port: number;
  state: string;
}

/**
 * The default "Show" filter for a target: open ports only for a range (CIDR)
 * scan, where nearly every probe is closed or filtered, and every result for
 * a single host.
 */
export function defaultPortScanShow(target: string): PortScanShow {
  return target.includes("/") ? "open" : "all";
}

/** The rows the filter lets through, in their given order. */
export function filterPortScanRows<T extends PortScanViewRow>(rows: T[], show: PortScanShow): T[] {
  return show === "open" ? rows.filter((r) => r.state === "open") : rows;
}

/** One row of a host-grouped listing. */
export interface GroupedPortScanRow<T> {
  row: T;
  /** This row starts its host's group. */
  firstOfHost: boolean;
  /** Open ports of this row's host, across all results (not just the shown ones). */
  hostOpen: number;
}

/**
 * Group `rows` by host, keeping hosts in the order they first appear and each
 * host's rows in their given order. `all` is every result, so a host's open
 * count stays right while a filter hides some of its rows.
 */
export function groupPortScanRows<T extends PortScanViewRow>(
  rows: T[],
  all: PortScanViewRow[]
): GroupedPortScanRow<T>[] {
  const openByHost = new Map<string, number>();
  for (const r of all) {
    if (r.state === "open") openByHost.set(r.host, (openByHost.get(r.host) ?? 0) + 1);
  }
  const byHost = new Map<string, T[]>();
  for (const r of rows) {
    const group = byHost.get(r.host);
    if (group) group.push(r);
    else byHost.set(r.host, [r]);
  }
  const out: GroupedPortScanRow<T>[] = [];
  for (const [host, group] of byHost) {
    group.forEach((row, i) =>
      out.push({ row, firstOfHost: i === 0, hostOpen: openByHost.get(host) ?? 0 })
    );
  }
  return out;
}
