import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { DiagnosticStatus } from "@/types/network";
import {
  networkToolRunState,
  useNetworkToolRunStates,
  useReportNetworkRunState,
} from "./networkToolRunState";
import { NetworkToolTabContext } from "./networkToolTab";
import { pingRunningText } from "./pingStats";

function Reporter({ status }: { status: DiagnosticStatus }) {
  useReportNetworkRunState(status);
  return null;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
  useNetworkToolRunStates.setState({ states: {} });
});

afterEach(() => {
  act(() => root.unmount());
});

function render(status: DiagnosticStatus, tabId: string | null = "tab-1") {
  act(() =>
    root.render(
      <NetworkToolTabContext.Provider value={tabId}>
        <Reporter status={status} />
      </NetworkToolTabContext.Provider>
    )
  );
}

const states = () => useNetworkToolRunStates.getState().states;

describe("networkToolRunState (#7088)", () => {
  it.each([
    ["idle", null],
    ["running", "running"],
    ["completed", "done"],
    ["canceled", null],
    ["error", "failed"],
  ] as const)("maps %s to %s", (status, state) => {
    expect(networkToolRunState(status)).toBe(state);
  });

  it("reports the panel's run to its tab and follows it", () => {
    render("idle");
    expect(states()).toEqual({});
    render("running");
    expect(states()).toEqual({ "tab-1": "running" });
    render("error");
    expect(states()).toEqual({ "tab-1": "failed" });
    render("running");
    render("canceled");
    expect(states()).toEqual({});
  });

  it("leaves no state behind once the panel (its tab) goes", () => {
    render("completed");
    expect(states()).toEqual({ "tab-1": "done" });
    act(() => root.unmount());
    expect(states()).toEqual({});
    root = createRoot(container);
  });

  it("reports nothing outside a tab", () => {
    render("running", null);
    expect(states()).toEqual({});
  });

  it("clears only a finished run's mark once seen; a failure stays", () => {
    const s = useNetworkToolRunStates.getState();
    s.setState("a", "done");
    s.setState("b", "failed");
    s.setState("c", "running");
    s.markSeen("a");
    s.markSeen("b");
    s.markSeen("c");
    expect(states()).toEqual({ b: "failed", c: "running" });
  });
});

describe("pingRunningText (#7088)", () => {
  it("says an endless ping runs until stopped", () => {
    expect(pingRunningText("db1", null, 0)).toBe("Pinging db1 until stopped…");
    expect(pingRunningText("db1", null, 12)).toBe("Pinging db1 until stopped… (12 sent)");
  });

  it("counts a ping with a count", () => {
    expect(pingRunningText("db1", 10, 3)).toBe("Pinging db1… 3 of 10");
  });
});
