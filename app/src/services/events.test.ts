import { describe, it, expect, vi, beforeEach } from "vitest";
import { listen } from "@tauri-apps/api/event";
import {
  onTerminalOutput,
  onVscodeEditComplete,
  onLogEntry,
  TerminalOutputDispatcher,
  onCredentialStoreLocked,
  onCredentialStoreUnlocked,
  onRecoveryWarningsAvailable,
  onCredentialStoreStatusChanged,
  base64ToBytes,
  bytesToBase64,
  type OutputChunk,
} from "./events";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

const mockedListen = vi.mocked(listen);

/**
 * Encode a byte array as a base64 string — matches the backend wire form for
 * terminal-output payloads (#2072), so tests can feed realistic payloads.
 */
function b64(bytes: number[]): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

describe("events service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("onTerminalOutput", () => {
    it("registers listener on terminal-output event", async () => {
      const unlisten = vi.fn();
      mockedListen.mockResolvedValue(unlisten);

      const callback = vi.fn();
      const result = await onTerminalOutput(callback);

      expect(mockedListen).toHaveBeenCalledWith("terminal-output", expect.any(Function));
      expect(result).toBe(unlisten);
    });

    it("transforms payload and calls callback with Uint8Array", async () => {
      let capturedHandler: ((event: unknown) => void) | undefined;
      mockedListen.mockImplementation((_event, handler) => {
        capturedHandler = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      const callback = vi.fn();
      await onTerminalOutput(callback);

      // Simulate Tauri event
      capturedHandler!({
        payload: { session_id: "sess-1", data: b64([72, 101, 108, 108, 111]) },
      });

      expect(callback).toHaveBeenCalledWith("sess-1", expect.any(Uint8Array));
      const data = callback.mock.calls[0][1] as Uint8Array;
      expect(Array.from(data)).toEqual([72, 101, 108, 108, 111]);
    });
  });

  describe("base64ToBytes (terminal-output decode, #2072)", () => {
    it("decodes an empty string to a zero-length array", () => {
      expect(base64ToBytes("")).toEqual(new Uint8Array(0));
    });

    it("round-trips every byte value 0x00–0xFF byte-for-byte", () => {
      const all = Array.from({ length: 256 }, (_, i) => i);
      expect(Array.from(base64ToBytes(b64(all)))).toEqual(all);
    });

    it("preserves high bytes and UTF-8 multi-byte sequences", () => {
      // "é🎉" as UTF-8 bytes, plus raw high/boundary bytes.
      const utf8 = Array.from(new TextEncoder().encode("é🎉"));
      const bytes = [0x00, 0x7f, 0x80, 0xfe, 0xff, ...utf8];
      expect(Array.from(base64ToBytes(b64(bytes)))).toEqual(bytes);
    });
  });

  // File bytes cross IPC as base64 on the write path; the encoder
  // must be the exact inverse of base64ToBytes for arbitrary bytes.
  describe("bytesToBase64 (file-write encode)", () => {
    it("encodes a zero-length array to the empty string", () => {
      expect(bytesToBase64(new Uint8Array(0))).toBe("");
      expect(bytesToBase64([])).toBe("");
    });

    it("is the exact inverse of base64ToBytes for every byte value 0x00–0xFF", () => {
      const all = Array.from({ length: 256 }, (_, i) => i);
      expect(bytesToBase64(all)).toBe(b64(all));
      expect(Array.from(base64ToBytes(bytesToBase64(Uint8Array.from(all))))).toEqual(all);
    });

    it("round-trips high bytes and non-UTF8 sequences byte-for-byte", () => {
      const bytes = new Uint8Array([0xff, 0xfe, 0xc0, 0xc1, 0x80, 0x00, 0x41]);
      expect(Array.from(base64ToBytes(bytesToBase64(bytes)))).toEqual(Array.from(bytes));
    });

    it("accepts both Uint8Array and number[] identically", () => {
      const nums = [1, 2, 3, 200, 255];
      expect(bytesToBase64(nums)).toBe(bytesToBase64(Uint8Array.from(nums)));
    });
  });

  describe("onVscodeEditComplete", () => {
    it("registers listener on vscode-edit-complete event", async () => {
      const unlisten = vi.fn();
      mockedListen.mockResolvedValue(unlisten);

      const callback = vi.fn();
      const result = await onVscodeEditComplete(callback);

      expect(mockedListen).toHaveBeenCalledWith("vscode-edit-complete", expect.any(Function));
      expect(result).toBe(unlisten);
    });

    it("calls callback with success payload", async () => {
      let capturedHandler: ((event: unknown) => void) | undefined;
      mockedListen.mockImplementation((_event, handler) => {
        capturedHandler = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      const callback = vi.fn();
      await onVscodeEditComplete(callback);

      const payload = {
        editId: "e1",
        remotePath: "/remote/file.txt",
        success: true,
        outcome: "saved",
        error: null,
        localPath: null,
      };
      capturedHandler!({ payload });

      expect(callback).toHaveBeenCalledWith(payload);
    });

    it("calls callback with error payload", async () => {
      let capturedHandler: ((event: unknown) => void) | undefined;
      mockedListen.mockImplementation((_event, handler) => {
        capturedHandler = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      const callback = vi.fn();
      await onVscodeEditComplete(callback);

      // A failed upload names the kept copy (#7726).
      const payload = {
        editId: "e1",
        remotePath: "/remote/file.txt",
        success: false,
        outcome: "failed",
        error: "Upload failed",
        localPath: "/cache/termihub/vscode-edit/e1/file.txt",
      };
      capturedHandler!({ payload });

      expect(callback).toHaveBeenCalledWith(payload);
    });
  });

  describe("onLogEntry", () => {
    it("registers listener on log-entry event", async () => {
      const unlisten = vi.fn();
      mockedListen.mockResolvedValue(unlisten);

      const callback = vi.fn();
      const result = await onLogEntry(callback);

      expect(mockedListen).toHaveBeenCalledWith("log-entry", expect.any(Function));
      expect(result).toBe(unlisten);
    });

    it("transforms payload and calls callback with LogEntry", async () => {
      let capturedHandler: ((event: unknown) => void) | undefined;
      mockedListen.mockImplementation((_event, handler) => {
        capturedHandler = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      const callback = vi.fn();
      await onLogEntry(callback);

      capturedHandler!({
        payload: {
          timestamp: "12:34:56.789",
          level: "INFO",
          target: "termihub::commands",
          message: "test message",
        },
      });

      expect(callback).toHaveBeenCalledWith({
        timestamp: "12:34:56.789",
        level: "INFO",
        target: "termihub::commands",
        message: "test message",
      });
    });
  });

  describe("TerminalOutputDispatcher", () => {
    let dispatcher: TerminalOutputDispatcher;

    beforeEach(() => {
      dispatcher = new TerminalOutputDispatcher();
    });

    it("init registers the global listeners", async () => {
      mockedListen.mockResolvedValue(vi.fn());

      await dispatcher.init();

      expect(mockedListen).toHaveBeenCalledTimes(2);
      expect(mockedListen).toHaveBeenCalledWith("terminal-output", expect.any(Function));
      expect(mockedListen).toHaveBeenCalledWith("terminal-exit", expect.any(Function));
    });

    it("init is idempotent — second call does nothing", async () => {
      mockedListen.mockResolvedValue(vi.fn());

      await dispatcher.init();
      await dispatcher.init();

      expect(mockedListen).toHaveBeenCalledTimes(2);
    });

    it("routes output events to the correct session callback", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      const cb1 = vi.fn();
      const cb2 = vi.fn();
      dispatcher.subscribeOutput("sess-1", cb1);
      dispatcher.subscribeOutput("sess-2", cb2);

      // Emit event for sess-1
      handlers["terminal-output"]({
        payload: { session_id: "sess-1", data: b64([65, 66]), offset: 7, epoch: 2 },
      });

      expect(cb1).toHaveBeenCalledTimes(1);
      expect(cb1).toHaveBeenCalledWith(expect.any(Uint8Array), {
        offset: 7,
        epoch: 2,
      });
      expect(Array.from(cb1.mock.calls[0][0] as Uint8Array)).toEqual([65, 66]);
      expect(cb2).not.toHaveBeenCalled();
    });

    it("routes exit events to the correct session callback", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      const cb = vi.fn();
      dispatcher.subscribeExit("sess-1", cb);

      handlers["terminal-exit"]({
        payload: { session_id: "sess-1", exit_code: 0 },
      });

      expect(cb).toHaveBeenCalledWith(0, null);
    });

    it("unsubscribe stops delivery", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      const cb = vi.fn();
      const unsub = dispatcher.subscribeOutput("sess-1", cb);

      // First event should be delivered
      handlers["terminal-output"]({
        payload: { session_id: "sess-1", data: b64([1]) },
      });
      expect(cb).toHaveBeenCalledTimes(1);

      // After unsubscribe, no delivery
      unsub();
      handlers["terminal-output"]({
        payload: { session_id: "sess-1", data: b64([2]) },
      });
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it("buffers output for sessions with no subscriber and does not throw", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      // No callback registered for "sess-unknown" — should not throw
      handlers["terminal-output"]({
        payload: { session_id: "sess-unknown", data: b64([1]) },
      });
    });

    it("flushes buffered output when subscriber registers", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      // Emit output BEFORE any subscriber registers
      handlers["terminal-output"]({
        payload: { session_id: "sess-pre", data: b64([72, 101]) },
      });
      handlers["terminal-output"]({
        payload: { session_id: "sess-pre", data: b64([108, 108, 111]) },
      });

      // Now subscribe — should receive the buffered chunks immediately
      const cb = vi.fn();
      dispatcher.subscribeOutput("sess-pre", cb);

      expect(cb).toHaveBeenCalledTimes(2);
      expect(Array.from(cb.mock.calls[0][0] as Uint8Array)).toEqual([72, 101]);
      expect(Array.from(cb.mock.calls[1][0] as Uint8Array)).toEqual([108, 108, 111]);
    });

    it("does not re-deliver buffered output on subsequent events", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      // Buffer one chunk before subscriber
      handlers["terminal-output"]({
        payload: { session_id: "sess-x", data: b64([1]) },
      });

      const cb = vi.fn();
      dispatcher.subscribeOutput("sess-x", cb);
      expect(cb).toHaveBeenCalledTimes(1); // flush

      // New event after subscription — should only deliver once
      handlers["terminal-output"]({
        payload: { session_id: "sess-x", data: b64([2]) },
      });
      expect(cb).toHaveBeenCalledTimes(2);
    });

    it("drops buffered pre-subscribe output when the session exits (#2073)", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      // Output buffered before any subscriber attaches...
      handlers["terminal-output"]({
        payload: { session_id: "sess-gone", data: b64([1, 2, 3]) },
      });
      // ...then the session exits before anyone subscribed.
      handlers["terminal-exit"]({
        payload: { session_id: "sess-gone", exit_code: 0 },
      });

      // A late output subscriber must NOT receive the now-dropped buffer.
      const outCb = vi.fn();
      dispatcher.subscribeOutput("sess-gone", outCb);
      expect(outCb).not.toHaveBeenCalled();

      // The buffered exit is still delivered so the tab learns the session died.
      const exitCb = vi.fn();
      dispatcher.subscribeExit("sess-gone", exitCb);
      expect(exitCb).toHaveBeenCalledWith(0, null);
    });

    it("caps buffered pre-subscribe output to a byte ceiling, dropping oldest chunks (#2073)", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      const CHUNK = 100_000; // four of these (~400 KB) exceed the 256 KiB ceiling
      const mk = (marker: number): string => b64(new Array(CHUNK).fill(marker));
      for (const marker of [1, 2, 3, 4]) {
        handlers["terminal-output"]({
          payload: { session_id: "sess-big", data: mk(marker) },
        });
      }

      const cb = vi.fn();
      dispatcher.subscribeOutput("sess-big", cb);

      const retainedBytes = cb.mock.calls.reduce(
        (n, [chunk]) => n + (chunk as Uint8Array).length,
        0
      );
      // The retained buffer stays under the 256 KiB ceiling.
      expect(retainedBytes).toBeLessThanOrEqual(256 * 1024);
      // The most recent chunk survived; the oldest was discarded.
      const markers = cb.mock.calls.map(([chunk]) => (chunk as Uint8Array)[0]);
      expect(markers).toContain(4);
      expect(markers).not.toContain(1);
    });

    it("buffers exit event for sessions with no subscriber", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      // Fire exit before any subscriber — should not throw
      handlers["terminal-exit"]({
        payload: { session_id: "sess-unsubbed", exit_code: 1 },
      });
    });

    it("delivers buffered exit when subscriber registers after exit fired", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      // Fire exit BEFORE any subscriber
      handlers["terminal-exit"]({
        payload: { session_id: "sess-pre-exit", exit_code: 42 },
      });

      // Now subscribe — should receive the buffered exit immediately
      const cb = vi.fn();
      dispatcher.subscribeExit("sess-pre-exit", cb);

      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb).toHaveBeenCalledWith(42, null);
    });

    it("passes the end cause to live and buffered exit subscribers (#5696)", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      const live = vi.fn();
      dispatcher.subscribeExit("sess-live", live);
      handlers["terminal-exit"]({
        payload: { session_id: "sess-live", exit_code: null, end_cause: "remote_closed" },
      });
      expect(live).toHaveBeenCalledWith(null, "remote_closed");

      handlers["terminal-exit"]({
        payload: { session_id: "sess-late", exit_code: null, end_cause: "io_error" },
      });
      const late = vi.fn();
      dispatcher.subscribeExit("sess-late", late);
      expect(late).toHaveBeenCalledWith(null, "io_error");
    });

    describe("an exit of an older stream of the session (#6032)", () => {
      let handlers: Record<string, (event: unknown) => void>;
      const output = (epoch: number) =>
        handlers["terminal-output"]({
          payload: { session_id: "s", data: b64([65]), offset: 0, epoch },
        });
      const exit = (epoch?: number) =>
        handlers["terminal-exit"]({
          payload: { session_id: "s", exit_code: null, ...(epoch ? { epoch } : {}) },
        });

      beforeEach(async () => {
        handlers = {};
        mockedListen.mockImplementation((eventName, handler) => {
          handlers[eventName as string] = handler as (event: unknown) => void;
          return Promise.resolve(vi.fn());
        });
        await dispatcher.init();
      });

      it("does not end a newer stream that already showed output", () => {
        const cb = vi.fn();
        dispatcher.subscribeExit("s", cb);
        output(2);
        exit(1);
        expect(cb).not.toHaveBeenCalled();
        exit(2);
        expect(cb).toHaveBeenCalledTimes(1);
      });

      it("keeps the output a newer stream buffered, and is not buffered itself", () => {
        output(2);
        exit(1);
        const exitCb = vi.fn();
        dispatcher.subscribeExit("s", exitCb);
        expect(exitCb).not.toHaveBeenCalled();
        const outputCb = vi.fn();
        dispatcher.subscribeOutput("s", outputCb);
        expect(outputCb).toHaveBeenCalledTimes(1);
      });

      it("buffered before a newer stream began, it is dropped when that stream shows output", () => {
        exit(1);
        output(2);
        const cb = vi.fn();
        dispatcher.subscribeExit("s", cb);
        expect(cb).not.toHaveBeenCalled();
      });

      it("does not end a subscriber attached to a newer stream, live or buffered", () => {
        const attached = vi.fn();
        const unsubscribe = dispatcher.subscribeExit("s", attached, () => 2);
        exit(1);
        expect(attached).not.toHaveBeenCalled();
        exit(2);
        expect(attached).toHaveBeenCalledTimes(1);
        unsubscribe();

        exit(1);
        const late = vi.fn();
        dispatcher.subscribeExit("s", late, () => 2);
        expect(late).not.toHaveBeenCalled();
      });

      it("late output of the older stream does not make its exit current again", () => {
        const cb = vi.fn();
        dispatcher.subscribeExit("s", cb);
        output(2);
        output(1);
        exit(1);
        expect(cb).not.toHaveBeenCalled();
      });

      it("of an emitter that does not say which stream ended, still ends it", () => {
        const cb = vi.fn();
        dispatcher.subscribeExit("s", cb, () => 2);
        output(2);
        exit();
        expect(cb).toHaveBeenCalledTimes(1);
      });
    });

    it("delivers buffered null exit code when exit_code is null", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      handlers["terminal-exit"]({
        payload: { session_id: "sess-null", exit_code: null },
      });

      const cb = vi.fn();
      dispatcher.subscribeExit("sess-null", cb);

      expect(cb).toHaveBeenCalledWith(null, null);
    });

    it("does not re-deliver buffered exit on a second subscribeExit call", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      handlers["terminal-exit"]({
        payload: { session_id: "sess-once", exit_code: 0 },
      });

      const cb1 = vi.fn();
      dispatcher.subscribeExit("sess-once", cb1);
      expect(cb1).toHaveBeenCalledTimes(1);

      // Second subscriber for same session should NOT get the already-consumed exit
      const cb2 = vi.fn();
      dispatcher.subscribeExit("sess-once", cb2);
      expect(cb2).not.toHaveBeenCalled();
    });

    it("clearPendingExit discards buffered exit so a subsequent subscriber does not see it", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      handlers["terminal-exit"]({
        payload: { session_id: "sess-cleared", exit_code: 5 },
      });

      dispatcher.clearPendingExit("sess-cleared");

      const cb = vi.fn();
      dispatcher.subscribeExit("sess-cleared", cb);

      expect(cb).not.toHaveBeenCalled();
    });

    it("clearPendingExit does not affect other sessions", async () => {
      expect(() => dispatcher.clearPendingExit("nonexistent-session")).not.toThrow();
    });

    it("does not buffer exit for sessions that already have a subscriber", async () => {
      const handlers: Record<string, (event: unknown) => void> = {};
      mockedListen.mockImplementation((eventName, handler) => {
        handlers[eventName as string] = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      await dispatcher.init();

      const cb1 = vi.fn();
      dispatcher.subscribeOutput("sess-a", cb1);

      handlers["terminal-output"]({
        payload: { session_id: "sess-a", data: b64([10]) },
      });
      expect(cb1).toHaveBeenCalledTimes(1);

      // Replace subscriber — should NOT get cb1's events again
      const cb2 = vi.fn();
      dispatcher.subscribeOutput("sess-a", cb2);
      expect(cb2).not.toHaveBeenCalled();
    });

    it("destroy calls unlisten and clears callbacks", async () => {
      const unlistenOutput = vi.fn();
      const unlistenExit = vi.fn();
      let callCount = 0;
      mockedListen.mockImplementation(() => {
        callCount++;
        if (callCount === 1) return Promise.resolve(unlistenOutput);
        return Promise.resolve(unlistenExit);
      });

      await dispatcher.init();

      const cb = vi.fn();
      dispatcher.subscribeOutput("sess-1", cb);

      dispatcher.destroy();

      expect(unlistenOutput).toHaveBeenCalled();
      expect(unlistenExit).toHaveBeenCalled();
    });

    it("can be re-initialized after destroy", async () => {
      mockedListen.mockResolvedValue(vi.fn());

      await dispatcher.init();
      dispatcher.destroy();

      vi.clearAllMocks();
      mockedListen.mockResolvedValue(vi.fn());

      await dispatcher.init();

      expect(mockedListen).toHaveBeenCalledTimes(2);
    });

    it("handles StrictMode race: destroy during pending init cleans up leaked listeners", async () => {
      // Simulate React StrictMode: mount → unmount → remount.
      // The first init()'s listen() promises are still pending when destroy() runs,
      // so unlistenOutput/Exit are null and destroy() can't clean them.
      // Without the generation counter fix, the pending listeners would leak as
      // duplicates alongside the second init()'s listeners.

      const unlisten1 = vi.fn();
      const unlisten2 = vi.fn();
      const unlisten3 = vi.fn();
      const unlisten4 = vi.fn();
      const unlisten5 = vi.fn();
      const unlisten6 = vi.fn();

      // First init: create deferred promises so listeners stay pending
      let resolve1!: (value: () => void) => void;
      let resolve2!: (value: () => void) => void;
      let resolve3!: (value: () => void) => void;
      const deferred1 = new Promise<() => void>((r) => (resolve1 = r));
      const deferred2 = new Promise<() => void>((r) => (resolve2 = r));
      const deferred3 = new Promise<() => void>((r) => (resolve3 = r));

      let callCount = 0;
      mockedListen.mockImplementation(() => {
        callCount++;
        if (callCount === 1) return deferred1;
        if (callCount === 2) return deferred2;
        if (callCount === 3) return deferred3;
        // Second init: resolve immediately
        if (callCount === 4) return Promise.resolve(unlisten4);
        if (callCount === 5) return Promise.resolve(unlisten5);
        return Promise.resolve(unlisten6);
      });

      // Mount: start init (listeners pending)
      const initPromise1 = dispatcher.init();

      // Unmount: destroy while listeners are still pending
      dispatcher.destroy();

      // Remount: second init
      const initPromise2 = dispatcher.init();

      // Now resolve the first init's pending listeners
      resolve1(unlisten1);
      resolve2(unlisten2);
      resolve3(unlisten3);

      await initPromise1;
      await initPromise2;

      // The first init's listeners should have been cleaned up by the generation check
      expect(unlisten1).toHaveBeenCalled();

      // The second init's listeners should NOT have been cleaned up
      expect(unlisten4).not.toHaveBeenCalled();
      expect(unlisten5).not.toHaveBeenCalled();
      expect(unlisten6).not.toHaveBeenCalled();
    });

    it("delivers output exactly once after StrictMode init-destroy-init cycle", async () => {
      // Regression test for issue #100 (doubled terminal text on macOS).
      // After a StrictMode mount → unmount → remount cycle, each output event
      // must invoke the session callback exactly once, not twice.

      // Simulate Tauri's event system: each listen() returns an unlisten fn.
      // When unlisten is called, the handler is deregistered. We track this
      // so we only fire handlers that are still active.
      interface Listener {
        handler: (event: unknown) => void;
        active: boolean;
      }
      const outputListeners: Listener[] = [];
      let resolveFirst!: (value: () => void) => void;

      let callCount = 0;
      mockedListen.mockImplementation((eventName, handler) => {
        callCount++;

        const listener: Listener = {
          handler: handler as (event: unknown) => void,
          active: true,
        };
        if (eventName === "terminal-output") {
          outputListeners.push(listener);
        }

        const unlisten = () => {
          listener.active = false;
        };

        // First init's first listen() call: return a deferred promise so init
        // suspends mid-flight (the remaining two listen() calls never run).
        if (callCount === 1) {
          return new Promise<() => void>((r) => {
            resolveFirst = r;
          });
        }

        // All other listen() calls: resolve immediately
        return Promise.resolve(unlisten);
      });

      // Simulate StrictMode lifecycle
      const initPromise1 = dispatcher.init(); // mount — suspends at first await
      dispatcher.destroy(); // unmount — initGeneration++
      const initPromise2 = dispatcher.init(); // remount — new listeners

      // Resolve the first init's pending listen() promise
      resolveFirst(() => {
        outputListeners[0].active = false;
      });

      await initPromise1;
      await initPromise2;

      // Subscribe a callback for a session
      const outputCb = vi.fn();
      dispatcher.subscribeOutput("sess-1", outputCb);

      // Fire terminal-output through all ACTIVE handlers only (simulates Tauri
      // delivering events only to registered listeners). Without the fix, two
      // handlers would remain active and the callback would fire twice.
      const event = { payload: { session_id: "sess-1", data: b64([65]) } };
      for (const l of outputListeners) {
        if (l.active) l.handler(event);
      }

      // The callback must have been called exactly once — not doubled
      expect(outputCb).toHaveBeenCalledTimes(1);
    });

    it("cleans up a partially-initialized listener without dereferencing nulled fields when destroy races mid-init", async () => {
      // Regression: destroy() runs while doInit() is suspended *after* the output
      // listener resolved (this.unlistenOutput already set) but *before* the exit
      // listener resolves. destroy() nulls this.unlistenOutput, so the stale
      // doInit's generation-mismatch cleanup must NOT call the nulled instance
      // field (that threw a TypeError and rejected the init promise). It must
      // instead unlisten the listener it itself just registered so it cannot leak.
      const unlistenOutput = vi.fn();
      const unlistenExit = vi.fn();

      let resolveExit!: (value: () => void) => void;
      const deferredExit = new Promise<() => void>((r) => (resolveExit = r));

      let callCount = 0;
      mockedListen.mockImplementation(() => {
        callCount++;
        // #1 output: resolves immediately so this.unlistenOutput gets set.
        if (callCount === 1) return Promise.resolve(unlistenOutput);
        // #2 exit: stays pending so init suspends inside doInit's second await.
        if (callCount === 2) return deferredExit;
        return Promise.resolve(vi.fn());
      });

      const initPromise = dispatcher.init();

      // Let the output listen() resolve: doInit is now suspended awaiting the
      // exit listen(), with this.unlistenOutput already assigned.
      await Promise.resolve();
      await Promise.resolve();

      // Unmount races in: destroy() bumps the generation and nulls the fields
      // it has (including this.unlistenOutput).
      dispatcher.destroy();

      // The exit listener finally resolves — the stale init must clean up
      // gracefully rather than throw on the nulled this.unlistenOutput.
      resolveExit(unlistenExit);

      await expect(initPromise).resolves.toBeUndefined();

      // destroy() unlistened the already-registered output listener exactly once.
      expect(unlistenOutput).toHaveBeenCalledTimes(1);
      // The mid-init exit listener the stale doInit registered was cleaned up
      // (exactly once) rather than leaking as a duplicate.
      expect(unlistenExit).toHaveBeenCalledTimes(1);
    });
  });

  describe("onCredentialStoreLocked", () => {
    it("registers listener on credential-store-locked event", async () => {
      const unlisten = vi.fn();
      mockedListen.mockResolvedValue(unlisten);

      const callback = vi.fn();
      const result = await onCredentialStoreLocked(callback);

      expect(mockedListen).toHaveBeenCalledWith("credential-store-locked", expect.any(Function));
      expect(result).toBe(unlisten);
    });

    it("calls callback with auto=true when the payload flags an auto-lock", async () => {
      let capturedHandler: ((event: unknown) => void) | undefined;
      mockedListen.mockImplementation((_event, handler) => {
        capturedHandler = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      const callback = vi.fn();
      await onCredentialStoreLocked(callback);

      capturedHandler!({ payload: { auto: true } });

      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith(true);
    });

    it("calls callback with auto=false when the payload flags a manual lock", async () => {
      let capturedHandler: ((event: unknown) => void) | undefined;
      mockedListen.mockImplementation((_event, handler) => {
        capturedHandler = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      const callback = vi.fn();
      await onCredentialStoreLocked(callback);

      capturedHandler!({ payload: { auto: false } });

      expect(callback).toHaveBeenCalledWith(false);
    });

    it("defaults to auto=false when no payload is present", async () => {
      let capturedHandler: ((event: unknown) => void) | undefined;
      mockedListen.mockImplementation((_event, handler) => {
        capturedHandler = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      const callback = vi.fn();
      await onCredentialStoreLocked(callback);

      capturedHandler!({ payload: null });

      expect(callback).toHaveBeenCalledWith(false);
    });
  });

  describe("onRecoveryWarningsAvailable (#7336)", () => {
    it("listens on recovery-warnings-available and calls back with no arguments", async () => {
      let capturedHandler: ((event: unknown) => void) | undefined;
      const unlisten = vi.fn();
      mockedListen.mockImplementation((_event, handler) => {
        capturedHandler = handler as (event: unknown) => void;
        return Promise.resolve(unlisten);
      });

      const callback = vi.fn();
      const result = await onRecoveryWarningsAvailable(callback);
      capturedHandler!({ payload: null });

      expect(mockedListen).toHaveBeenCalledWith(
        "recovery-warnings-available",
        expect.any(Function)
      );
      expect(callback).toHaveBeenCalledWith();
      expect(result).toBe(unlisten);
    });
  });

  describe("onCredentialStoreUnlocked", () => {
    it("registers listener on credential-store-unlocked event", async () => {
      const unlisten = vi.fn();
      mockedListen.mockResolvedValue(unlisten);

      const callback = vi.fn();
      const result = await onCredentialStoreUnlocked(callback);

      expect(mockedListen).toHaveBeenCalledWith("credential-store-unlocked", expect.any(Function));
      expect(result).toBe(unlisten);
    });

    it("calls callback with no arguments", async () => {
      let capturedHandler: ((event: unknown) => void) | undefined;
      mockedListen.mockImplementation((_event, handler) => {
        capturedHandler = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      const callback = vi.fn();
      await onCredentialStoreUnlocked(callback);

      capturedHandler!({ payload: null });

      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith();
    });
  });

  describe("TerminalOutputDispatcher.holdOutput (#5990)", () => {
    const CAP = 256 * 1024;
    let emit: (text: string, sessionId?: string) => void;
    let dispatcher: TerminalOutputDispatcher;

    beforeEach(async () => {
      let handler: ((event: unknown) => void) | undefined;
      const ends = new Map<string, number>();
      mockedListen.mockImplementation((name, cb) => {
        if (name === "terminal-output") handler = cb as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });
      emit = (text, sessionId = "sess-1") => {
        const data = new TextEncoder().encode(text);
        const offset = ends.get(sessionId) ?? 0;
        ends.set(sessionId, offset + data.length);
        handler!({
          payload: { session_id: sessionId, data: bytesToBase64(data), offset, epoch: 1 },
        });
      };
      dispatcher = new TerminalOutputDispatcher();
      await dispatcher.init();
    });

    const texts = (chunks: OutputChunk[]) =>
      chunks.map((c) => `${c.position.offset}:${new TextDecoder().decode(c.data)}`);

    it("takes over waiting output and collects what comes, with positions", () => {
      emit("ab");
      const hold = dispatcher.holdOutput("sess-1");
      emit("cd");
      emit("other", "sess-2");
      expect(texts(hold.drain())).toEqual(["0:ab", "2:cd"]);
      // Drained: the next output waits for a subscriber again, and only that.
      emit("ef");
      const seen: string[] = [];
      dispatcher.subscribeOutput("sess-1", (data, position) =>
        seen.push(...texts([{ data, position }]))
      );
      expect(seen).toEqual(["4:ef"]);
      expect(hold.drain()).toEqual([]);
    });

    it("collects for each holder, also while another tab shows the session", () => {
      const shown: string[] = [];
      dispatcher.subscribeOutput("sess-1", (data, position) =>
        shown.push(...texts([{ data, position }]))
      );
      const first = dispatcher.holdOutput("sess-1");
      const second = dispatcher.holdOutput("sess-1");
      emit("x");
      expect(texts(first.drain())).toEqual(["0:x"]);
      emit("y");
      expect(texts(second.drain())).toEqual(["0:x", "1:y"]);
      expect(shown).toEqual(["0:x", "1:y"]);
    });

    it("has no cap while it holds", () => {
      const hold = dispatcher.holdOutput("sess-1");
      for (let i = 0; i < 4; i += 1) emit("z".repeat(CAP / 2));
      expect(hold.drain().reduce((n, c) => n + c.data.length, 0)).toBe(2 * CAP);
    });

    it("gives a released hold back to the next subscriber, capped again", () => {
      const hold = dispatcher.holdOutput("sess-1");
      for (let i = 0; i < 4; i += 1) emit(`${i}`.repeat(CAP / 2));
      hold.release();
      hold.release();
      const starts: number[] = [];
      dispatcher.subscribeOutput("sess-1", (_, { offset }) => starts.push(offset));
      expect(starts).toEqual([CAP, (3 * CAP) / 2]);
    });

    it("drops a released hold when another tab shows the session", () => {
      const seen = vi.fn();
      dispatcher.subscribeOutput("sess-1", seen);
      const hold = dispatcher.holdOutput("sess-1");
      emit("x");
      hold.release();
      const late = vi.fn();
      dispatcher.subscribeOutput("sess-1", late);
      expect(seen).toHaveBeenCalledTimes(1);
      expect(late).not.toHaveBeenCalled();
    });
  });

  describe("onCredentialStoreStatusChanged", () => {
    it("registers listener on credential-store-status-changed event", async () => {
      const unlisten = vi.fn();
      mockedListen.mockResolvedValue(unlisten);

      const callback = vi.fn();
      const result = await onCredentialStoreStatusChanged(callback);

      expect(mockedListen).toHaveBeenCalledWith(
        "credential-store-status-changed",
        expect.any(Function)
      );
      expect(result).toBe(unlisten);
    });

    it("calls callback with status info payload", async () => {
      let capturedHandler: ((event: unknown) => void) | undefined;
      mockedListen.mockImplementation((_event, handler) => {
        capturedHandler = handler as (event: unknown) => void;
        return Promise.resolve(vi.fn());
      });

      const callback = vi.fn();
      await onCredentialStoreStatusChanged(callback);

      const statusInfo = {
        mode: "master_password",
        status: "unlocked",
      };
      capturedHandler!({ payload: statusInfo });

      expect(callback).toHaveBeenCalledWith(statusInfo);
    });
  });
});
