import type { TracerouteHop } from "@/types/network";

/**
 * Shown on a hop that did not answer (#6835). Silence is normal for many
 * routers, so the table must not read it as the point where the trace broke.
 */
export const NO_REPLY_LABEL = "No reply";
export const NO_REPLY_TOOLTIP =
  "This router did not answer the probe. That is common and does not mean the route breaks here, unless every later hop is also silent.";

/**
 * The router's reverse-DNS name, or `null` when it has none.
 *
 * Agents from before #6835 put the bare address in `host`; that is not a name.
 */
export function hopRouterName(hop: TracerouteHop): string | null {
  const name = hop.host?.trim();
  if (!name || name === hop.ip) return null;
  return name;
}

/** "name (ip)" when the router has a name, else just the address. */
export function hopRouterLabel(hop: TracerouteHop): string | null {
  if (!hop.ip) return null;
  const name = hopRouterName(hop);
  return name ? `${name} (${hop.ip})` : hop.ip;
}

/** Mean of a hop's answered round trips, or `null` when none answered. */
export function hopAverageRtt(hop: TracerouteHop | undefined): number | null {
  const valid = hop?.rttMs.filter((r): r is number => r != null) ?? [];
  return valid.length > 0 ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
}

function plural(n: number): string {
  return `${n} hop${n === 1 ? "" : "s"}`;
}

/**
 * Whether a finished trace reached its target.
 *
 * The trace stops early only when the target answers, so a trace that ended
 * before `maxHops` with an answering last hop reached it. At exactly `maxHops`
 * the last hop must be the target itself, which only an address target shows.
 */
export function traceReachedTarget(
  hops: TracerouteHop[],
  target: string,
  maxHops: number
): boolean {
  const last = hops[hops.length - 1];
  if (!last?.ip) return false;
  return hops.length < maxHops || last.ip === target.trim();
}

/**
 * The line under a finished trace (#6835): whether it reached the target, in
 * how many hops, and the target's round trip, not a route-wide average.
 */
export function traceOutcome(hops: TracerouteHop[], target: string, maxHops: number): string {
  const name = target.trim() || "the target";
  if (!traceReachedTarget(hops, target, maxHops)) {
    return `Did not reach ${name} after ${plural(hops.length)}`;
  }
  const avg = hopAverageRtt(hops[hops.length - 1]);
  const rtt = avg != null ? ` · ${avg.toFixed(0)} ms round trip` : "";
  return `Reached ${name} in ${plural(hops.length)}${rtt}`;
}
