/**
 * Tests for the network-tool error block (#6836): heading, sentence, one next
 * step that opens the sibling tool on the same host, and the raw text behind
 * Details.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { NetworkToolError } from "./NetworkToolError";

let container: HTMLDivElement;
let root: Root;
const openTool = vi.fn();

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);

describe("NetworkToolError", () => {
  beforeEach(() => {
    useAppStore.setState({ openNetworkDiagnosticTab: openTool });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("names an unresolvable host and opens a DNS lookup on it", () => {
    act(() => {
      root.render(
        <NetworkToolError
          error="Could not resolve host nowhere.invalid"
          tool="ping"
          host=" nowhere.invalid "
        />
      );
    });
    expect(byTestId("ping-error")?.getAttribute("data-kind")).toBe("dns");
    expect(container.querySelector(".network-error__heading")?.textContent).toBe(
      "Host name not found"
    );
    const step = byTestId("ping-error-step") as HTMLButtonElement;
    expect(step.textContent).toContain("Look up the name");
    act(() => step.click());
    expect(openTool).toHaveBeenCalledWith("dns-lookup", "nowhere.invalid");
  });

  it("keeps the raw text behind a collapsed Details", () => {
    act(() => {
      root.render(<NetworkToolError error="Host unreachable: no route" tool="ping" host="h" />);
    });
    const details = byTestId("ping-error-details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("Host unreachable: no route");
    expect(byTestId("ping-error-step")?.textContent).toContain("Run traceroute");
  });

  it("shows an unrecognised failure's own words in place", () => {
    act(() => {
      root.render(
        <NetworkToolError error="This agent is too old. Update the agent." tool="open-ports" />
      );
    });
    expect(container.querySelector(".network-error__text")?.textContent).toBe(
      "This agent is too old. Update the agent."
    );
    expect(byTestId("open-ports-error-details")).toBeNull();
  });

  it("types the failure by its code when the backend sent one (#6846)", () => {
    act(() => {
      root.render(
        <NetworkToolError error="Zeitüberschreitung" code="timeout" tool="ping" host="h" />
      );
    });
    expect(byTestId("ping-error")?.getAttribute("data-kind")).toBe("timeout");
    expect(byTestId("ping-error-step")?.textContent).toContain("Run traceroute");
  });

  it("offers no step without a host", () => {
    act(() => {
      root.render(<NetworkToolError error="Could not resolve host x" tool="ping-sweep" />);
    });
    expect(byTestId("ping-sweep-error-step")).toBeNull();
  });
});
