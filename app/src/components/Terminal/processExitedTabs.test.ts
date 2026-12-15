import { describe, it, expect } from "vitest";
import { exitedPersistentConnections, processExitedTabMap } from "./processExitedTabs";

describe("processExitedTabMap (#5955, #7495)", () => {
  it("marks an exited tab whose process ended", () => {
    const map = processExitedTabMap(
      { t1: true },
      { t1: { exit: { code: 1, reason: "dropped" }, endCause: undefined } }
    );
    expect(map).toEqual({ t1: true });
  });

  it("leaves out a tab that has not exited", () => {
    const map = processExitedTabMap(
      {},
      { t1: { exit: { code: 1, reason: "dropped" }, endCause: undefined } }
    );
    expect(map).toEqual({});
  });

  it("leaves out a tab the user killed", () => {
    const map = processExitedTabMap(
      { t1: true },
      { t1: { exit: { code: null, reason: "killed" }, endCause: undefined } }
    );
    expect(map).toEqual({});
  });
});

describe("exitedPersistentConnections (#7495)", () => {
  it("maps a connection whose only tab shows a process exit to that tab", () => {
    const exited = exitedPersistentConnections(
      [{ id: "t1", persistentConnectionId: "a:d" }],
      { t1: true },
      { t1: true }
    );
    expect([...exited]).toEqual([["a:d", "t1"]]);
  });

  it("leaves out a connection another tab still runs", () => {
    const exited = exitedPersistentConnections(
      [
        { id: "t1", persistentConnectionId: "a:d" },
        { id: "t2", persistentConnectionId: "a:d" },
      ],
      { t1: true },
      { t1: true }
    );
    expect(exited.size).toBe(0);
  });

  it("leaves out a tab that ended without a process exit", () => {
    const exited = exitedPersistentConnections(
      [{ id: "t1", persistentConnectionId: "a:d" }],
      { t1: true },
      {}
    );
    expect(exited.size).toBe(0);
  });

  it("ignores tabs with no persistent connection", () => {
    expect(exitedPersistentConnections([{ id: "t1" }], { t1: true }, { t1: true }).size).toBe(0);
  });
});
