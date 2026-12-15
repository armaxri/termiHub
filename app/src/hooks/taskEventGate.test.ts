import { describe, it, expect, vi } from "vitest";
import { createTaskEventGate } from "./taskEventGate";

describe("createTaskEventGate", () => {
  it("buffers events until bound, then replays only the bound task's events", () => {
    const gate = createTaskEventGate();
    const own = vi.fn();
    const stale = vi.fn();
    gate.deliver("old", stale);
    gate.deliver("new", own);
    expect(own).not.toHaveBeenCalled();

    gate.bind("new");
    expect(own).toHaveBeenCalledTimes(1);
    expect(stale).not.toHaveBeenCalled();
  });

  it("filters by the bound id after binding", () => {
    const gate = createTaskEventGate();
    gate.bind("t1");
    const own = vi.fn();
    const other = vi.fn();
    gate.deliver("t1", own);
    gate.deliver("t2", other);
    expect(own).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it("stops replaying once a replayed event closes the gate", () => {
    const gate = createTaskEventGate();
    const after = vi.fn();
    gate.deliver("t1", () => gate.close());
    gate.deliver("t1", after);
    gate.bind("t1");
    expect(after).not.toHaveBeenCalled();
  });

  it("ignores everything once closed", () => {
    const gate = createTaskEventGate();
    const handler = vi.fn();
    gate.deliver("t1", handler);
    gate.close();
    gate.bind("t1");
    gate.deliver("t1", handler);
    expect(handler).not.toHaveBeenCalled();
  });

  it("keeps the first bound id", () => {
    const gate = createTaskEventGate();
    gate.bind("t1");
    gate.bind("t2");
    const handler = vi.fn();
    gate.deliver("t2", handler);
    expect(handler).not.toHaveBeenCalled();
  });
});
