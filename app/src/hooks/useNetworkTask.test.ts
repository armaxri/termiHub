import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  useNetworkTask,
  type NetworkTaskContext,
  type UseNetworkTaskOptions,
} from "./useNetworkTask";

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const toastFailure = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast/toast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/Toast/toast")>();
  return { ...actual, toast: { ...actual.toast, failure: toastFailure } };
});

function Harness({
  opts,
  onResult,
}: {
  opts: UseNetworkTaskOptions;
  onResult: (r: ReturnType<typeof useNetworkTask>) => void;
}) {
  onResult(useNetworkTask(opts));
  return null;
}

describe("useNetworkTask", () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: ReturnType<typeof useNetworkTask>;

  /** Render the hook; returns the captured subscribe context + the unlisten mock. */
  function mount(overrides: Partial<UseNetworkTaskOptions> = {}) {
    const unlisten = vi.fn();
    let ctx: NetworkTaskContext | null = null;
    const opts: UseNetworkTaskOptions = {
      start: vi.fn(() => Promise.resolve("task-1")),
      cancel: vi.fn(() => Promise.resolve()),
      subscribe: vi.fn(async (c: NetworkTaskContext) => {
        ctx = c;
        c.register(unlisten);
      }),
      logScope: "test",
      stopFailedTitle: "Couldn't stop the test",
      ...overrides,
    };
    act(() => {
      root.render(createElement(Harness, { opts, onResult: (r) => (latest = r) }));
    });
    return { opts, unlisten, getCtx: () => ctx! };
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("starts idle", () => {
    mount();
    expect(latest.status).toBe("idle");
    expect(latest.error).toBeNull();
  });

  it("subscribes before starting and goes running", async () => {
    const { opts } = mount();
    await act(async () => {
      await latest.run();
    });
    expect(opts.subscribe).toHaveBeenCalledTimes(1);
    expect(opts.start).toHaveBeenCalledTimes(1);
    // subscribe must be registered before start so no early event is missed.
    expect(vi.mocked(opts.subscribe).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(opts.start).mock.invocationCallOrder[0]
    );
    expect(latest.status).toBe("running");
  });

  it("calls onReset on each run", async () => {
    const onReset = vi.fn();
    mount({ onReset });
    await act(async () => {
      await latest.run();
    });
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("replays the task's early events once its id resolves, then filters by id", async () => {
    // A deferred start keeps the id pending mid-run; resolve it inside the same
    // act() so no promise dangles across the act boundary.
    let resolveStart: (id: string) => void = () => {};
    const start = vi.fn(() => new Promise<string>((r) => (resolveStart = r)));
    const { getCtx } = mount({ start });
    const early = vi.fn();
    const stale = vi.fn();
    await act(async () => {
      const runPromise = latest.run();
      await Promise.resolve(); // let subscribe() run so ctx is captured
      // Before the id is known, events are held back.
      getCtx().forTask("task-1", early);
      getCtx().forTask("old-task", stale);
      expect(early).not.toHaveBeenCalled();
      resolveStart("task-1");
      await runPromise;
    });
    expect(early).toHaveBeenCalledTimes(1);
    expect(stale).not.toHaveBeenCalled();
    // Once known, only the matching id is applied.
    const own = vi.fn();
    const other = vi.fn();
    getCtx().forTask("task-1", own);
    getCtx().forTask("other", other);
    expect(own).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it("an earlier task's complete event does not end a run whose id is pending (#6362)", async () => {
    let resolveStart: (id: string) => void = () => {};
    const start = vi.fn(() => new Promise<string>((r) => (resolveStart = r)));
    const { getCtx } = mount({ start });
    await act(async () => {
      const runPromise = latest.run();
      await Promise.resolve();
      getCtx().forTask("old-task", () => getCtx().finish("completed"));
      resolveStart("task-1");
      await runPromise;
    });
    expect(latest.status).toBe("running");
  });

  it("a buffered complete of its own task finishes the run once the id resolves", async () => {
    let resolveStart: (id: string) => void = () => {};
    const start = vi.fn(() => new Promise<string>((r) => (resolveStart = r)));
    const { getCtx, opts } = mount({ start });
    await act(async () => {
      const runPromise = latest.run();
      await Promise.resolve();
      getCtx().forTask("task-1", () => getCtx().finish("error", "boom"));
      resolveStart("task-1");
      await runPromise;
    });
    expect(latest.status).toBe("error");
    expect(latest.error).toBe("boom");
    // The finished task's id is not re-armed: Stop has nothing to cancel.
    await act(async () => {
      await latest.stop();
    });
    expect(opts.cancel).not.toHaveBeenCalled();
  });

  it("finish('completed') sets status and tears down listeners", async () => {
    const { getCtx, unlisten } = mount();
    await act(async () => {
      await latest.run();
    });
    act(() => getCtx().finish("completed"));
    expect(latest.status).toBe("completed");
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("finish('error', msg) sets error and tears down", async () => {
    const { getCtx, unlisten } = mount();
    await act(async () => {
      await latest.run();
    });
    act(() => getCtx().finish("error", "boom"));
    expect(latest.status).toBe("error");
    expect(latest.error).toBe("boom");
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("stop cancels the task, reports canceled, and tears down", async () => {
    const { opts, unlisten } = mount();
    await act(async () => {
      await latest.run();
    });
    await act(async () => {
      await latest.stop();
    });
    expect(opts.cancel).toHaveBeenCalledWith("task-1");
    expect(latest.status).toBe("canceled");
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("a failed stop keeps the run going and says the stop failed (#9810)", async () => {
    const cancel = vi.fn((): Promise<void> => Promise.reject(new Error("agent unreachable")));
    const { unlisten } = mount({ cancel, stopFailedTitle: "Couldn't stop the trace" });
    await act(async () => {
      await latest.run();
    });
    await act(async () => {
      await latest.stop();
    });
    expect(cancel).toHaveBeenCalledWith("task-1");
    // The run may still be going: never claim it stopped.
    expect(latest.status).toBe("running");
    expect(unlisten).not.toHaveBeenCalled();
    expect(toastFailure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't stop the trace" })
    );
    // A retried Stop still reaches the same task.
    cancel.mockImplementationOnce(() => Promise.resolve());
    await act(async () => {
      await latest.stop();
    });
    expect(cancel).toHaveBeenLastCalledWith("task-1");
    expect(latest.status).toBe("canceled");
  });

  it("stop is a no-op when nothing is running", async () => {
    const { opts } = mount();
    await act(async () => {
      await latest.stop();
    });
    expect(opts.cancel).not.toHaveBeenCalled();
  });

  it("surfaces a start failure as an error and tears down", async () => {
    const start = vi.fn(() => Promise.reject(new Error("nope")));
    const { unlisten } = mount({ start });
    await act(async () => {
      await latest.run();
    });
    expect(latest.status).toBe("error");
    expect(latest.error).toContain("nope");
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("cancels an in-flight task on unmount", async () => {
    const { opts } = mount();
    await act(async () => {
      await latest.run();
    });
    act(() => root.unmount());
    expect(opts.cancel).toHaveBeenCalledWith("task-1");
  });
  // #4375: a run whose start() resolves after the hook unmounted must
  // cancel the task it started, since nothing else is left to cancel it.
  it("cancels a task whose start resolves after unmount", async () => {
    let resolveStart: (id: string) => void = () => {};
    const start = vi.fn(() => new Promise<string>((r) => (resolveStart = r)));
    const { opts } = mount({ start });
    let runPromise: Promise<void> = Promise.resolve();
    await act(async () => {
      runPromise = latest.run();
      await Promise.resolve();
    });
    act(() => root.unmount());
    expect(opts.cancel).not.toHaveBeenCalled();
    resolveStart("late-task");
    await runPromise;
    expect(opts.cancel).toHaveBeenCalledWith("late-task");
  });

  it("tears down a listener registered after unmount", async () => {
    const lateUnlisten = vi.fn();
    let resolveSubscribe: () => void = () => {};
    const subscribe = vi.fn(
      (c: NetworkTaskContext) =>
        new Promise<void>((r) => {
          resolveSubscribe = () => {
            c.register(lateUnlisten);
            r();
          };
        })
    );
    const { opts } = mount({ subscribe });
    let runPromise: Promise<void> = Promise.resolve();
    await act(async () => {
      runPromise = latest.run();
      await Promise.resolve();
    });
    act(() => root.unmount());
    resolveSubscribe();
    await runPromise;
    expect(lateUnlisten).toHaveBeenCalledTimes(1);
    // The run was abandoned before start, so no backend task was launched.
    expect(opts.start).not.toHaveBeenCalled();
  });

  it("cancels a superseded run's task when a newer run started first", async () => {
    const resolvers: Array<(id: string) => void> = [];
    const start = vi.fn(() => new Promise<string>((r) => resolvers.push(r)));
    const { opts } = mount({ start });
    let first: Promise<void> = Promise.resolve();
    let second: Promise<void> = Promise.resolve();
    await act(async () => {
      first = latest.run();
      await Promise.resolve();
      await Promise.resolve();
      second = latest.run();
      await Promise.resolve();
      await Promise.resolve();
      resolvers[0]("old-task");
      await first;
      resolvers[1]("new-task");
      await second;
    });
    expect(opts.cancel).toHaveBeenCalledWith("old-task");
    expect(opts.cancel).not.toHaveBeenCalledWith("new-task");
    // The newer run owns the task id: stop cancels it, not the superseded one.
    vi.mocked(opts.cancel).mockClear();
    await act(async () => {
      await latest.stop();
    });
    expect(opts.cancel).toHaveBeenCalledWith("new-task");
  });

  it("does not re-arm the task id when the run finished before start resolved", async () => {
    let resolveStart: (id: string) => void = () => {};
    const start = vi.fn(() => new Promise<string>((r) => (resolveStart = r)));
    const { opts, getCtx } = mount({ start });
    await act(async () => {
      const runPromise = latest.run();
      await Promise.resolve();
      getCtx().finish("completed");
      resolveStart("done-task");
      await runPromise;
    });
    expect(latest.status).toBe("completed");
    await act(async () => {
      await latest.stop();
    });
    // stop() is a no-op: the finished task's id was never stored.
    expect(opts.cancel).not.toHaveBeenCalled();
  });
});
