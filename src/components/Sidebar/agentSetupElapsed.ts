/**
 * How long a running agent setup has taken, and whether it has gone quiet
 * (#6692). A setup that hangs on the host (#6689) sends no more steps; after
 * {@link SETUP_QUIET_LIMIT_MS} without one, the row and the wizard say so and
 * offer a way out instead of a busy dot that spins forever.
 */

/** How long a setup may go without a step before it reads as stalled. */
export const SETUP_QUIET_LIMIT_MS = 60_000;

/** A duration as `m:ss`, or `h:mm:ss` from an hour on. Negative counts as 0. */
export function formatSetupElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** What a running setup's clock says. */
export interface SetupElapsedView {
  /** Time since the setup started, as `m:ss`. */
  elapsed: string;
  /** Time since its last step, as `m:ss`. */
  quietFor: string;
  /** No step for {@link SETUP_QUIET_LIMIT_MS} or longer. */
  stalled: boolean;
}

/** The clock of a setup that started at `since` and last moved at `lastActivity`. */
export function setupElapsedView(
  now: number,
  since: number,
  lastActivity: number = since
): SetupElapsedView {
  const quietMs = now - lastActivity;
  return {
    elapsed: formatSetupElapsed(now - since),
    quietFor: formatSetupElapsed(quietMs),
    stalled: quietMs >= SETUP_QUIET_LIMIT_MS,
  };
}
