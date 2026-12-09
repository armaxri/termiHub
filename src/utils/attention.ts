/**
 * One vocabulary for "something needs your attention" (#6901).
 *
 * Every place that says something waits for the user uses the same two tones
 * and the same words, so a dot means the same thing in the status bar, on the
 * activity bar, on the gear button and on a sidebar row:
 *
 * - **notice** (amber, `--color-notice`): something is offered or waits for a
 *   step, such as an update, a download in progress or a restart that is left;
 * - **error** (red, `--color-error`): something failed, or the update is a
 *   security update.
 *
 * Where each shows (written down in `docs/copy-style.md`, "Needs attention"):
 *
 * - an **activity-bar count badge**: items inside that view need action
 *   (Plugins: updates, notice; Network tools: monitors down, error);
 * - a **gear dot**: an app-level step is pending (app update available,
 *   downloading or ready to restart); the gear menu's "Updates" item repeats it;
 * - a **status-bar chip** carries a `StatusDot` of the same tone, and its
 *   accessible name says the count.
 */
import type { UpdateChip } from "@/components/StatusBar/updateChipState";

/** The two attention tones: offered or waiting (notice), failed (error). */
export type AttentionTone = "notice" | "error";

/** What needs attention: its tone and the words its dot and name say. */
export interface Attention {
  tone: AttentionTone;
  /** The accessible name of its dot ("Update available"). */
  label: string;
}

/**
 * The Services chip's dot for the health of the services that need a look
 * (#6901): red when one has an error, amber when one is not reachable or
 * waits, none otherwise.
 */
export function servicesAttentionTone(healths: readonly string[]): AttentionTone | null {
  if (healths.includes("error")) return "error";
  return healths.length > 0 ? "notice" : null;
}

/** "1 update" / "3 updates". */
export function updateCount(count: number): string {
  return `${count} ${count === 1 ? "update" : "updates"}`;
}

/** "1 update available" / "3 updates available": what a count badge says. */
export function updatesAvailableLabel(count: number): string {
  return `${updateCount(count)} available`;
}

/**
 * The app-level attention for the update chip (#6899), or `null` when there is
 * nothing to do (no update, or a skipped version). The gear button and its
 * "Updates" item show this; the status-bar chip shows the same dot.
 */
export function appUpdateAttention(chip: UpdateChip | null): Attention | null {
  if (!chip?.dot) return null;
  switch (chip.kind) {
    case "downloading":
      return { tone: chip.dot, label: "Update downloading" };
    case "ready":
      return { tone: chip.dot, label: "Restart to update" };
    default:
      return {
        tone: chip.dot,
        label: chip.dot === "error" ? "Security update available" : "Update available",
      };
  }
}
