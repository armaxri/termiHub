/**
 * Moving keyboard focus once a command's result has rendered (#7171, #8592).
 *
 * A command changes store state and React renders the result on a later frame.
 * The focus step waits for that render, and for a closing palette (a modal that
 * still owns focus) to let go, by retrying once per animation frame. The
 * sidebar views ({@link focusSidebarWhenShown}) and the panels a split or Focus
 * panel makes active ({@link focusActivePanelWhenShown}) share it.
 */

/**
 * How many animation frames to wait for the result to render and for a closing
 * palette to let go of focus before giving up (about half a second).
 */
const MAX_FRAMES = 30;

/** Whether a modal surface is open: it owns focus, so nothing is moved. */
export function modalIsOpen(): boolean {
  return (
    document.querySelector("[role='dialog'][aria-modal='true'], [role='alertdialog']") !== null
  );
}

/** Retry `attempt` once per frame until it reports done or the frames run out. */
export function onEachFrame(attempt: () => boolean): void {
  let frames = 0;
  const step = (): void => {
    if (attempt()) return;
    if (++frames < MAX_FRAMES) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
