import type { PingResult } from "@/types/network";

/**
 * How many of the latest replies the latency chart draws (#9809): 2 minutes at
 * the default 1 s interval. Only the chart is windowed; Export, Copy and the
 * run history get every kept reply.
 */
export const PING_CHART_WINDOW = 120;

/**
 * The most replies one ping run keeps in memory (#9809). A ping left running
 * for days stops growing here; the oldest replies are dropped, and the footer,
 * the export and the copy say so ({@link pingTruncationNote}).
 */
export const MAX_KEPT_PING_REPLIES = 100_000;

/**
 * Append a reply to a run's kept list in place, dropping the oldest once the
 * list is over `cap`. In place, so a fast ping does not copy a 100,000-entry
 * array on every reply.
 */
export function appendPingReply(kept: PingResult[], reply: PingResult, cap: number): void {
  kept.push(reply);
  if (kept.length > cap) kept.splice(0, kept.length - cap);
}

/**
 * The note shown when the run sent more replies than it kept, or `null` when
 * every reply is kept: "Showing the last 100,000 of 250,000 replies".
 */
export function pingTruncationNote(kept: number, total: number): string | null {
  if (total <= kept) return null;
  return `Showing the last ${kept.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} replies`;
}
