/**
 * A failed connect to a host that is not there offers the network tool that
 * checks it (#6833): Ping host for an unreachable host or a timeout, Look up
 * host for a name that does not resolve, prefilled with the host.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const openNetworkDiagnosticTab = vi.fn();
vi.mock("@/store/appStore", () => ({
  useAppStore: (select: (s: object) => unknown) => select({ openNetworkDiagnosticTab }),
}));

import type { RunLocation } from "@/types/tunnel";
import type { ConnectionErrorKind } from "@/utils/connectionErrorHints";
import { NetworkStepButton } from "./NetworkStepButton";

let container: HTMLDivElement;
let root: Root;

function render(errorKind: ConnectionErrorKind, host?: string, runLocation?: RunLocation) {
  act(() =>
    root.render(
      <NetworkStepButton
        errorKind={errorKind}
        host={host}
        connectionId="conn-1"
        testId="step"
        runLocation={runLocation}
      />
    )
  );
  return container.querySelector<HTMLButtonElement>('[data-testid="step"]');
}

describe("NetworkStepButton (#6833)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("pings an unreachable host, prefilled with it", () => {
    const button = render("unreachable", " db1.example.com ");
    expect(button?.textContent).toBe("Ping host");
    act(() => button!.click());
    expect(openNetworkDiagnosticTab).toHaveBeenCalledWith("ping", "db1.example.com", "conn-1");
  });

  it("pings a host that timed out", () => {
    expect(render("timeout", "db1")?.textContent).toBe("Ping host");
  });

  it("looks up a name that does not resolve", () => {
    const button = render("dns", "db1.typo");
    expect(button?.textContent).toBe("Look up host");
    act(() => button!.click());
    expect(openNetworkDiagnosticTab).toHaveBeenCalledWith("dns-lookup", "db1.typo", "conn-1");
  });

  it("runs an agent session's step on its agent (#6878)", () => {
    const agent: RunLocation = { kind: "agent", agentId: "agent-lab" };
    const button = render("unreachable", "db1", agent);
    act(() => button!.click());
    expect(openNetworkDiagnosticTab).toHaveBeenCalledWith(
      "ping",
      "db1",
      "conn-1",
      undefined,
      agent
    );
  });

  it("offers nothing for a host that answered, or without a host", () => {
    expect(render("refused", "db1")).toBeNull();
    expect(render("auth", "db1")).toBeNull();
    expect(render("unreachable", "")).toBeNull();
    expect(render("unreachable")).toBeNull();
  });
});
