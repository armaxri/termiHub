/**
 * Send items one at a time, in the order they were queued.
 *
 * Each Tauri `invoke` of an `async` command runs as its own task on the
 * backend's runtime, so two invokes fired back to back can reach the backend
 * in either order. Remote-desktop input must not: ⌘C arrives as Ctrl down,
 * C down, C up, Ctrl up within a millisecond, and on the nightly macOS runner
 * the C press overtook the Ctrl press, so the remote typed a plain "c"
 * instead of Ctrl+C.
 *
 * The first item is sent at once (no added latency); later items wait until
 * the one in flight has settled. `merge` may replace the last item still
 * waiting with a newer one (a pointer move superseding the previous move), so
 * a slow backend does not build up a backlog of stale moves.
 */
export interface OrderedSenderOptions<T> {
  /** Sends one item; the next one is sent once this settles. */
  send: (item: T) => Promise<unknown>;
  /** Called with a failed send's error; the queue goes on with the next item. */
  onError: (error: unknown, item: T) => void;
  /** Whether `next` may replace `waiting`, the last item not yet sent. */
  merge?: (waiting: T, next: T) => boolean;
}

export type OrderedSender<T> = (item: T) => void;

export function createOrderedSender<T>(options: OrderedSenderOptions<T>): OrderedSender<T> {
  const { send, onError, merge } = options;
  const waiting: T[] = [];
  let sending = false;

  const drain = async () => {
    sending = true;
    try {
      for (let item = waiting.shift(); item !== undefined; item = waiting.shift()) {
        try {
          await send(item);
        } catch (error) {
          onError(error, item);
        }
      }
    } finally {
      sending = false;
    }
  };

  return (item: T) => {
    const last = waiting.length > 0 ? waiting[waiting.length - 1] : undefined;
    if (last !== undefined && merge?.(last, item)) {
      waiting[waiting.length - 1] = item;
    } else {
      waiting.push(item);
    }
    if (!sending) void drain();
  };
}
