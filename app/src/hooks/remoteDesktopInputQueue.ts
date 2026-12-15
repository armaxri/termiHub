import type { RemoteDesktopInput } from "@/types/remoteDesktop";

/** One queued remote-desktop send: an input, or a release of everything held. */
export interface QueuedInput {
  sessionId: string;
  /** The input to send; absent for a release of every held key and button. */
  event?: RemoteDesktopInput;
}

/**
 * Whether `next` may replace `waiting`, a queued input not yet sent: a
 * pointer move with the same buttons held makes the older move stale. Keys,
 * wheel steps, button changes and releases are never dropped.
 */
export function supersedesQueuedInput(waiting: QueuedInput, next: QueuedInput): boolean {
  const a = waiting.event;
  const b = next.event;
  return (
    waiting.sessionId === next.sessionId &&
    a?.kind === "pointer" &&
    b?.kind === "pointer" &&
    a.buttons === b.buttons
  );
}
