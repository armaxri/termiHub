/**
 * One automation run state, one colour (#8062). The wait bar, the sidebar row
 * and the tab badge all say "waits for you"; they did it in amber, amber and
 * violet, so the tab was not linked to the waiting run. Every surface that
 * colours a run state now names the state with {@link runToneClass}, and
 * `styles/automationRunTone.css` maps each state to its one theme token as
 * `--run-tone`. A surface paints with `var(--run-tone)` and nothing else.
 */

/** The run states a surface colours. */
export const AUTOMATION_RUN_STATES = ["running", "waiting", "failed", "blocked"] as const;

/** One of {@link AUTOMATION_RUN_STATES}. */
export type AutomationRunState = (typeof AUTOMATION_RUN_STATES)[number];

/**
 * The class that gives an element, and everything in it, the state's tone as
 * `--run-tone`.
 */
export function runToneClass(state: AutomationRunState): string {
  return `run-tone--${state}`;
}
