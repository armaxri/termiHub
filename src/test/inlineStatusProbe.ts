/**
 * Tells a test whether a dialog's inline status line (#5830) was live when a
 * toast was raised: a success/info toast raised then lands in that line, and a
 * dialog that closes right after takes it down unseen (#6708, #6718).
 *
 * Wire it into a test file with:
 *
 * ```ts
 * vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
 *   (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
 * );
 * ```
 *
 * then {@link inlineStatusLive} reads whether a status line is registered.
 */
import type * as ToastModule from "@/components/ui/Toast/toast";

/** Dialog status lines registered right now. */
const live = { count: 0 };

/** Whether any dialog status line is registered right now. */
export function inlineStatusLive(): boolean {
  return live.count > 0;
}

/**
 * A `vi.mock` factory body for `@/components/ui/Toast/toast` that counts the
 * registered status lines and otherwise keeps the real module.
 *
 * @param importOriginal - the factory's `importOriginal` argument.
 */
export async function probeInlineStatus(
  importOriginal: () => Promise<unknown>
): Promise<typeof ToastModule> {
  const actual = (await importOriginal()) as typeof ToastModule;
  return {
    ...actual,
    registerInlineStatusSink: (sink) => {
      live.count += 1;
      const unregister = actual.registerInlineStatusSink(sink);
      return () => {
        live.count -= 1;
        unregister();
      };
    },
  };
}

/**
 * Record each call of a mocked toast function with whether a dialog status
 * line was live at that moment.
 *
 * @param fn - a mocked `toast.success` / `toast.info`.
 * @returns the recorded calls, in order.
 */
export function recordToastCalls(fn: {
  mockImplementation: (impl: (message: unknown) => string | number) => unknown;
}): { message: string; inline: boolean }[] {
  const calls: { message: string; inline: boolean }[] = [];
  fn.mockImplementation((message) => {
    calls.push({ message: String(message), inline: inlineStatusLive() });
    return "toast-id";
  });
  return calls;
}
