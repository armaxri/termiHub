/**
 * The run items of a bulk menu (#9818, #9935, #9969): an item that acts on
 * none names no count ("Start", never "Start 0"), and its reason, and the
 * rest it names, say why each left-out row is left out.
 */
import { describe, expect, it, vi } from "vitest";
import { bulkRunItem, bulkRunLabel, bulkRunReason } from "./bulkRunItems";

describe("bulkRunLabel", () => {
  it("names the count it acts on and the rest it leaves alone", () => {
    expect(bulkRunLabel("start", 2, 2)).toBe("Start 2");
    expect(bulkRunLabel("stop", 2, 3)).toBe("Stop 2 (1 is already stopped)");
    expect(bulkRunLabel("pause", 1, 3)).toBe("Pause 1 (2 are not running)");
  });

  it("drops the count when it acts on none (#9969)", () => {
    expect(bulkRunLabel("start", 0, 2)).toBe("Start");
    expect(bulkRunLabel("stop", 0, 2)).toBe("Stop");
    expect(bulkRunLabel("pause", 0, 2)).toBe("Pause");
    expect(bulkRunLabel("restart", 0, 2)).toBe("Restart");
  });

  it("names the true cause of the rows it leaves alone (#9969)", () => {
    expect(bulkRunLabel("start", 1, 3, { setUpAgain: 1 })).toBe(
      "Start 1 (1 is already running, 1 needs setting up again)"
    );
    expect(bulkRunLabel("start", 1, 3, { setUpAgain: 2 })).toBe(
      "Start 1 (2 need setting up again)"
    );
    expect(bulkRunLabel("stop", 1, 2, { stopping: 1 })).toBe("Stop 1 (1 is stopping)");
    expect(bulkRunLabel("pause", 1, 2, { paused: 1 })).toBe("Pause 1 (1 is already paused)");
    expect(bulkRunLabel("start", 1, 2, { chooseConnection: 1 })).toBe(
      "Start 1 (1 needs an SSH connection chosen)"
    );
  });
});

describe("bulkRunReason", () => {
  it("keeps the item's own reason when every row is in that state", () => {
    expect(bulkRunReason("start", 2, {}, "All of them already run")).toBe(
      "All of them already run"
    );
  });

  it("says they need setting up again when none can start here (#9969)", () => {
    expect(bulkRunReason("start", 2, { setUpAgain: 2 }, "All of them already run")).toBe(
      "All of them need setting up again"
    );
  });

  it("names both causes when the rows are left out for different reasons (#9969)", () => {
    expect(bulkRunReason("start", 2, { setUpAgain: 1 }, "All of them already run")).toBe(
      "1 is already running, 1 needs setting up again"
    );
    expect(bulkRunReason("stop", 3, { stopping: 2 }, "None of them runs")).toBe(
      "1 is already stopped, 2 are stopping"
    );
  });

  it("speaks for one cause that covers all of them", () => {
    expect(bulkRunReason("stop", 2, { stopping: 2 }, "None of them runs")).toBe(
      "All of them are stopping"
    );
    expect(bulkRunReason("pause", 2, { paused: 2 }, "None of them runs")).toBe(
      "All of them are already paused"
    );
    expect(bulkRunReason("start", 2, { chooseConnection: 2 }, "All of them already run")).toBe(
      "All of them need an SSH connection chosen"
    );
  });
});

describe("bulkRunItem", () => {
  type Row = { id: string; state: "running" | "stopped" | "unreadable" };
  const rows: Row[] = [
    { id: "a", state: "running" },
    { id: "b", state: "unreadable" },
  ];

  it("is off with no count and the true reason when it acts on none (#9969)", () => {
    const item = bulkRunItem({
      id: "start",
      items: rows,
      acts: (row) => row.state === "stopped",
      whyNot: (row) => (row.state === "unreadable" ? "setUpAgain" : null),
      icon: null,
      run: vi.fn(),
      noneReason: "All of them already run",
    });
    expect(item.label).toBe("Start");
    expect(item.disabledReason).toBe("1 is already running, 1 needs setting up again");
  });

  it("acts on those it can, naming the rest by their cause", () => {
    const run = vi.fn();
    const item = bulkRunItem({
      id: "start",
      items: [...rows, { id: "c", state: "stopped" as const }],
      acts: (row) => row.state === "stopped",
      whyNot: (row) => (row.state === "unreadable" ? "setUpAgain" : null),
      icon: null,
      run,
      noneReason: "All of them already run",
    });
    expect(item.label).toBe("Start 1 (1 is already running, 1 needs setting up again)");
    expect(item.disabledReason).toBeNull();
    item.onSelect();
    expect(run).toHaveBeenCalledWith([{ id: "c", state: "stopped" }]);
  });
});
