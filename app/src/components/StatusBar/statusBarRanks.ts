/**
 * The status bar's one ranking table (#6390, #8717): every app item's rank,
 * read by its `StatusBarSlot` and by the tests, so the order the bar gives up
 * room in is decided in one place.
 *
 * As the window narrows an item takes its short form at `compactPriority` and
 * moves into "N more" at `priority`, lowest first, in one fixed order:
 * - Swap and Net leave first.
 * - The develop badge, neutral counts and the workspace shorten to their icon
 *   and leave.
 * - Disk, Mem, CPU follow; a warning keeps its words until just before them
 *   ({@link WARNING_COMPACT_RANK}).
 * - The lock, the notification bell and any warning stay until the session
 *   and host shorten (with an ellipsis), which happens only after every metric
 *   has gone ({@link WARNING_HIDE_RANK}).
 *
 * At 800 px with an SSH tab and live host stats this keeps CPU, Mem and the
 * bell in the bar (#8717).
 */

/** When an item shortens and when it leaves the bar. */
export interface StatusBarRank {
  /** When it moves into the "+N" popover: higher stays longer. */
  priority: number;
  /** When it takes its short form; defaults to `priority`. */
  compactPriority?: number;
}

/**
 * An item in a warning state (a schedule that will not run, services needing
 * a look, a metric past its threshold, an update to take) stays in the bar
 * until just before the host and session leave it.
 */
export const WARNING_HIDE_RANK = 95;

/**
 * A warning keeps its words until just before Disk, Mem and CPU leave; its
 * short form is a warning-coloured icon with its count.
 */
export const WARNING_COMPACT_RANK = 39;

export const STATUS_BAR_RANKS = {
  // Left side, in bar order.
  window: { priority: 25, compactPriority: 15 },
  // The active workspace (#6523): its name shortens with the neutral counts
  // and leaves just after them.
  workspace: { priority: 39, compactPriority: 24 },
  broadcast: { priority: 86, compactPriority: 70 },
  schedules: { priority: 35, compactPriority: 24 },
  // A running automation types into your hosts (#9552): it stays a step
  // longer than the schedules beside it; one that waits for you is a warning.
  automations: { priority: 36, compactPriority: 24 },
  portable: { priority: 20 },
  // The interface size (#6754) is the only feedback for its shortcut, so
  // "Interface 110 %" keeps its words past the warnings' words and Disk
  // (#6769), and shortens and leaves just before Mem.
  "interface-size": { priority: 41 },
  ssh: { priority: 100, compactPriority: 90 },
  serial: { priority: 100, compactPriority: 90 },
  telnet: { priority: 100, compactPriority: 90 },
  "local-shell": { priority: 100, compactPriority: 90 },
  // A Docker or Podman tab's container (#10267), ranked with the other session chips.
  docker: { priority: 100, compactPriority: 90 },
  "remote-desktop": { priority: 100, compactPriority: 90 },
  monitoring: { priority: 96, compactPriority: 88 },
  "persistent-sessions": { priority: 33 },
  services: { priority: 36, compactPriority: 24 },
  // Background hosts that need a look and down HTTP monitors (#9206): always a
  // warning, so it stays like the other attention chips.
  "monitoring-attention": { priority: 36, compactPriority: 24 },
  plugins: { priority: 34, compactPriority: 24 },
  agents: { priority: 37, compactPriority: 24 },
  transfers: { priority: 38 },
  "plugin-widgets-left": { priority: 10 },
  // Right side.
  "credential-store": { priority: 95 },
  "plugin-widgets-right": { priority: 10 },
  highlighting: { priority: 18, compactPriority: 12 },
  // A bare "develop" badge or a skipped version leaves before the metrics
  // (#8717); an update to take is a warning and stays.
  update: { priority: 30 },
  // Ranked with the lock (#8717): an 800 px bar keeps the bell.
  notifications: { priority: 95 },
  // A host's metrics, nested in the host-stats item.
  "metric-cpu": { priority: 44 },
  "metric-mem": { priority: 42 },
  "metric-disk": { priority: 40 },
  "metric-swap": { priority: 20 },
  "metric-net": { priority: 21 },
} as const satisfies Record<string, StatusBarRank>;

/** An app status item with a rank in {@link STATUS_BAR_RANKS}. */
export type StatusBarRankId = keyof typeof STATUS_BAR_RANKS;

/** The rank props for the `StatusBarSlot` of `id`. */
export function statusBarRank(id: StatusBarRankId): StatusBarRank {
  return STATUS_BAR_RANKS[id];
}
