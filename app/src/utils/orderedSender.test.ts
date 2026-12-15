import { describe, expect, it, vi } from "vitest";
import { flushMacrotask as flush } from "@/test/flushAsync";
import { createOrderedSender } from "./orderedSender";

/** A send whose calls settle only when the test says so. */
function deferredSend() {
  const calls: { item: string; resolve: () => void; reject: (e: unknown) => void }[] = [];
  const send = vi.fn(
    (item: string) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ item, resolve, reject });
      })
  );
  return { send, calls };
}

describe("createOrderedSender", () => {
  it("sends the first item at once", () => {
    const { send } = deferredSend();
    const enqueue = createOrderedSender({ send, onError: vi.fn() });
    enqueue("ctrl-down");
    expect(send).toHaveBeenCalledWith("ctrl-down");
  });

  it("holds later items until the one in flight settles, in order", async () => {
    // ⌘C on macOS: Ctrl down, then C down/up in the same tick, then Ctrl up.
    const { send, calls } = deferredSend();
    const enqueue = createOrderedSender({ send, onError: vi.fn() });
    enqueue("ctrl-down");
    enqueue("c-down");
    enqueue("c-up");
    expect(send.mock.calls.map(([i]) => i)).toEqual(["ctrl-down"]);
    calls[0].resolve();
    await flush();
    expect(send.mock.calls.map(([i]) => i)).toEqual(["ctrl-down", "c-down"]);
    calls[1].resolve();
    await flush();
    enqueue("ctrl-up");
    calls[2].resolve();
    await flush();
    calls[3].resolve();
    await flush();
    expect(send.mock.calls.map(([i]) => i)).toEqual(["ctrl-down", "c-down", "c-up", "ctrl-up"]);
  });

  it("reports a failed send and goes on with the next item", async () => {
    const { send, calls } = deferredSend();
    const onError = vi.fn();
    const enqueue = createOrderedSender({ send, onError });
    enqueue("a");
    enqueue("b");
    calls[0].reject(new Error("gone"));
    await flush();
    expect(onError).toHaveBeenCalledWith(expect.any(Error), "a");
    expect(send).toHaveBeenLastCalledWith("b");
  });

  it("lets merge replace only the last item still waiting", async () => {
    const { send, calls } = deferredSend();
    const enqueue = createOrderedSender({
      send,
      onError: vi.fn(),
      merge: (waiting, next) => waiting.startsWith("move") && next.startsWith("move"),
    });
    enqueue("move-1"); // in flight, never merged away
    enqueue("move-2");
    enqueue("move-3");
    enqueue("key");
    enqueue("move-4");
    for (let i = 0; i < 4; i++) {
      calls[i]?.resolve();
      await flush();
    }
    expect(send.mock.calls.map(([i]) => i)).toEqual(["move-1", "move-3", "key", "move-4"]);
  });

  it("sends at once again after the queue drained", async () => {
    const { send, calls } = deferredSend();
    const enqueue = createOrderedSender({ send, onError: vi.fn() });
    enqueue("a");
    calls[0].resolve();
    await flush();
    enqueue("b");
    expect(send).toHaveBeenLastCalledWith("b");
  });
});
