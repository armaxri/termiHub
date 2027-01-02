import { toast } from "@/components/ui";
import { quoteName } from "@/utils/joinWords";
import { showUndoToast } from "@/utils/undoableDelete";

/** `data-testid` of the toast that tells a changed port; its Undo is `<id>-undo`. */
export const SERVICE_PORT_MOVED_TOAST_TEST_ID = "service-port-moved-toast";

/** A service that "Use N" moves from port `from` to port `to`. */
export interface ServicePortMove {
  name: string;
  from: number;
  to: number;
  /** Save it listening on `port`. Rejects when the save failed. */
  save: (port: number) => Promise<void>;
  /** Start it. A failure is told where it failed, then rejects. */
  start: () => Promise<void>;
  /** Whether it runs or starts now, so Undo stops it first. */
  active: () => boolean;
  /** Stop it. A failure is told where it failed, then rejects. */
  stop: () => Promise<void>;
}

/**
 * "Use 8081" beside "Port 8080 is already in use" (#6063), the one
 * implementation for tunnels and file servers: save the service on the other
 * port and start it. The port changes at once, without a confirm, like every
 * one-click fix, so a toast says so and offers Undo (#10147): a client set to
 * the old port would otherwise stop working without a word.
 *
 * Rejects when the start failed (already told), so a caller can tell it too.
 */
export async function moveServicePort(move: ServicePortMove): Promise<void> {
  try {
    await move.save(move.to);
  } catch (err) {
    toast.failure({ title: `Couldn't change the port of ${quoteName(move.name)}`, reason: err });
    return;
  }
  try {
    await move.start();
  } finally {
    // The port changed whether or not it started: Undo is offered either way.
    showUndoToast(`${quoteName(move.name)} now opens on port ${move.to} (was ${move.from})`, {
      testId: SERVICE_PORT_MOVED_TOAST_TEST_ID,
      onUndo: () => void undoPortMove(move),
    });
  }
}

/**
 * Undo of {@link moveServicePort}: back as it was before, on the old port and
 * not running (it could not start there).
 */
async function undoPortMove(move: ServicePortMove): Promise<void> {
  if (move.active()) {
    try {
      await move.stop();
    } catch {
      // Told where it failed; the port stays, as it still runs on it.
      return;
    }
  }
  try {
    await move.save(move.from);
  } catch (err) {
    toast.failure({
      title: `Couldn't put back port ${move.from} of ${quoteName(move.name)}`,
      reason: err,
    });
  }
}
