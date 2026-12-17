import type { TabStatus } from "@/utils/tabStatus";

/**
 * The states a hidden tab can be in that the "N more" button shows (#7935),
 * worst first: a failed tab wins over one whose session ended (dropped), which
 * wins over one whose process exited, then one taken over by another
 * termiHub, then one still (re)connecting. Every other state (connected,
 * starting, an agent setup's outcome) needs no attention and shows no mark.
 */
const ATTENTION_ORDER = ["failed", "disconnected", "exited", "evicted", "connecting"] as const;

type AttentionStatus = (typeof ATTENTION_ORDER)[number];

/** The short word for each state in the button's name: "1 failed, 2 ended". */
const ATTENTION_WORD: Record<AttentionStatus, string> = {
  failed: "failed",
  disconnected: "ended",
  exited: "exited",
  evicted: "taken over",
  connecting: "connecting",
};

function rank(status: TabStatus | undefined): number {
  return status === undefined ? -1 : (ATTENTION_ORDER as readonly TabStatus[]).indexOf(status);
}

/**
 * The state mark of the "N more" button: the worst state among the tabs it
 * hides, or `undefined` when none of them needs attention.
 */
export function worstOverflowStatus(
  statuses: ReadonlyArray<TabStatus | undefined>
): AttentionStatus | undefined {
  let worst: AttentionStatus | undefined;
  for (const status of statuses) {
    const r = rank(status);
    if (r >= 0 && (worst === undefined || r < rank(worst))) worst = ATTENTION_ORDER[r];
  }
  return worst;
}

/**
 * The "N more" button's accessible name and tooltip: the count, then how many
 * hidden tabs are in each state that needs attention, worst first
 * ("4 more tabs, 1 failed, 2 ended").
 */
export function overflowStatusSummary(
  hiddenCount: number,
  statuses: ReadonlyArray<TabStatus | undefined>
): string {
  const head = `${hiddenCount} more ${hiddenCount === 1 ? "tab" : "tabs"}`;
  const counts = ATTENTION_ORDER.map(
    (status) => [status, statuses.filter((s) => s === status).length] as const
  ).filter(([, n]) => n > 0);
  return [head, ...counts.map(([status, n]) => `${n} ${ATTENTION_WORD[status]}`)].join(", ");
}
