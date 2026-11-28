/**
 * Transfers bridge — the domain is region-authoritative (#2229). These tests
 * drive the bridge against the in-memory {@link FakeTransferTransport} store twin
 * and assert: it subscribes and fans the projected view out to listeners, caches
 * the latest view for synchronous reads, and dispatches the client-originated
 * `transfer.*` intents (which round-trip back into the projected view). Best-effort
 * dispatch never throws, even on a rejected ack.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Intent, IntentAck } from "@/services/transport";
import {
  __emitTransfersViewForTest,
  currentTransfersView,
  dispatchTransferIntent,
  dispatchTransferIntentBestEffort,
  ensureTransfersSubscribed,
  onTransfersView,
  type TransfersView,
} from "./transfersBridge";
import {
  fakeTransferEntry,
  installTransferHarness,
  transfersView,
  type FakeTransferTransport,
} from "@/test/transferHarness";

let transport: FakeTransferTransport;
let teardown: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  ({ transport, teardown } = installTransferHarness());
});

afterEach(() => {
  teardown();
  vi.useRealTimers();
});

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("subscription + fan-out", () => {
  it("fans the seeded region view out to listeners and caches it", async () => {
    const received: TransfersView[] = [];
    const unsubscribe = onTransfersView((v) => received.push(v));

    transport.seed(transfersView([fakeTransferEntry("t1")], true));
    await ensureTransfersSubscribed();

    expect(received[received.length - 1]).toEqual(currentTransfersView());
    expect(currentTransfersView().minimized).toBe(true);
    expect(Object.keys(currentTransfersView().queue)).toEqual(["t1"]);
    unsubscribe();
  });
});

describe("version guard (FES-006)", () => {
  it("applies the first snapshot, then a newer one, and drops a stale older one", () => {
    const v1 = transfersView([fakeTransferEntry("t1", { transferred: 100 })]);
    const v2 = transfersView([fakeTransferEntry("t1", { transferred: 500 })]);
    const stale = transfersView([fakeTransferEntry("t1", { transferred: 999 })]);

    __emitTransfersViewForTest(v1, 1);
    expect(currentTransfersView().queue.t1.transferred).toBe(100);

    __emitTransfersViewForTest(v2, 2);
    expect(currentTransfersView().queue.t1.transferred).toBe(500);

    // A strictly older version is dropped — the newer view stays.
    __emitTransfersViewForTest(stale, 1);
    expect(currentTransfersView().queue.t1.transferred).toBe(500);
  });
});

describe("dispatchTransferIntent", () => {
  it("dispatches the client intents that round-trip into the projected view", async () => {
    transport.seed(transfersView([fakeTransferEntry("t1", { state: "completed", percent: 100 })]));
    await ensureTransfersSubscribed();

    await dispatchTransferIntent("transfer.clearCompleted", {});
    expect(currentTransfersView().queue).toEqual({});
    expect(transport.kinds()).toContain("transfer.clearCompleted");
  });

  it("seed is idempotent server-side (never clobbers an advanced row)", async () => {
    transport.seed(transfersView([fakeTransferEntry("t1", { state: "active", transferred: 800 })]));
    await ensureTransfersSubscribed();

    await dispatchTransferIntent("transfer.seed", {
      seed: { id: "t1", sessionId: "s", direction: "download", name: "t1.bin" },
    });
    // The existing (further-along) row is preserved.
    expect(currentTransfersView().queue.t1.transferred).toBe(800);
    expect(currentTransfersView().queue.t1.state).toBe("active");
  });

  // #4387: the client reconcile poll is retired. A row's terminal state reaches
  // the projection from the backend's own server-side fold — no client intent.
  it.each(["completed", "failed", "cancelled"] as const)(
    "a %s row settles from server-side projection updates alone",
    async (state) => {
      await ensureTransfersSubscribed();
      dispatchTransferIntentBestEffort("transfer.seed", {
        seed: { id: "t1", sessionId: "sess-1", direction: "download", name: "t1.bin" },
      });
      await flush();
      expect(currentTransfersView().queue.t1.state).toBe("queued");

      const base = {
        transferId: "t1",
        sessionId: "sess-1",
        direction: "download" as const,
        fileName: "t1.bin",
        path: "/t1.bin",
        total: 1000,
        speed: 0,
      };
      transport.serverFold({ ...base, transferred: 400, phase: "transferring", state: "active" });
      expect(currentTransfersView().queue.t1.state).toBe("active");

      const phase = state === "completed" ? "done" : state === "failed" ? "error" : "cancelled";
      transport.serverFold({ ...base, transferred: 1000, phase, state });
      expect(currentTransfersView().queue.t1.state).toBe(state);
      // Nothing but the registration seed was ever dispatched by the client.
      expect(transport.kinds()).toEqual(["transfer.seed"]);
    }
  );
});

describe("dispatchTransferIntentBestEffort", () => {
  it("swallows a rejected ack without throwing", async () => {
    vi.spyOn(transport, "dispatch").mockResolvedValue({
      intentId: "x",
      status: "rejected",
      error: { message: "nope" },
      produced: [],
    } as unknown as IntentAck);
    expect(() => dispatchTransferIntentBestEffort("transfer.remove", { id: "gone" })).not.toThrow();
    await flush();
  });

  it("records the dispatched intent shape", async () => {
    await ensureTransfersSubscribed();
    dispatchTransferIntentBestEffort("transfer.setMinimized", { minimized: true });
    await flush();
    const last = transport.dispatched[transport.dispatched.length - 1] as Intent;
    expect(last.kind).toBe("transfer.setMinimized");
    expect(last.payload).toEqual({ minimized: true });
  });
});
