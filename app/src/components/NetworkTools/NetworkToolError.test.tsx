/**
 * Tests for the network-tool error block (#6836): heading, sentence, one next
 * step that opens the sibling tool on the same host, and the raw text behind
 * Details.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { useRunLocationStore } from "@/store/runLocationStore";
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
    useRunLocationStore.setState({ networkToolLocations: {} });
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

  it("draws the failure glyph on the shared notice (#8338)", () => {
    act(() => {
      root.render(<NetworkToolError error="Host unreachable: no route" tool="ping" host="h" />);
    });
    const notice = container.querySelector(".ui-pane-notice");
    expect(notice?.classList).toContain("ui-pane-notice--error");
    expect(notice?.classList).toContain("ui-pane-notice--inline");
    const glyph = notice?.querySelector('[data-icon="failure"]');
    expect(glyph?.classList).toContain("lucide-octagon-x");
    expect(glyph?.classList).toContain("ui-meaning-tone--failure");
  });

  it("shows a permission limit as a warning (#8338)", () => {
    act(() => {
      root.render(
        <NetworkToolError error="Permission denied reading the socket table" tool="open-ports" />
      );
    });
    const notice = container.querySelector(".ui-pane-notice");
    expect(notice?.classList).toContain("ui-pane-notice--warning");
    expect(notice?.querySelector('[data-icon="warning"]')?.classList).toContain(
      "ui-meaning-tone--warning"
    );
    const text = container.querySelector(".network-error__text")?.textContent ?? "";
    expect(text).toContain("this computer");
    expect(text).not.toMatch(/administrator/i);
  });

  it("names the agent a permission failure ran on (#8338)", () => {
    useRunLocationStore.setState({
      networkToolLocations: { ping: { kind: "agent", agentId: "missing" } },
    });
    act(() => {
      root.render(
        <NetworkToolError error="Insufficient privileges for ICMP: x" tool="ping" host="h" />
      );
    });
    const text = container.querySelector(".network-error__text")?.textContent ?? "";
    expect(text).toContain("on the agent");
    expect(text).toContain("the agent's user");
  });

  it("shows an invalid input's reason in place and marks its field (#8338)", () => {
    const panel = document.createElement("div");
    panel.className = "network-panel";
    const field = document.createElement("input");
    field.id = "ping-sweep-host";
    panel.appendChild(field);
    const host = document.createElement("div");
    panel.appendChild(host);
    container.appendChild(panel);
    const hostRoot = createRoot(host);
    act(() => {
      hostRoot.render(
        <NetworkToolError
          error="Invalid parameter: invalid CIDR “192.168.1.0/33”: invalid prefix"
          code="invalid_params"
          tool="ping-sweep"
        />
      );
    });
    expect(container.querySelector(".network-error__heading")?.textContent).toBe("Check the input");
    const text = container.querySelector(".network-error__text");
    expect(text?.textContent).toBe("Invalid CIDR “192.168.1.0/33”: invalid prefix");
    // The reason is the text: nothing more hides behind Details.
    expect(byTestId("ping-sweep-error-details")).toBeNull();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.classList).toContain("ui-input--error");
    expect(field.getAttribute("aria-describedby")).toBe(text?.id);
    expect(document.activeElement).toBe(field);
    const edit = byTestId("ping-sweep-error-field") as HTMLButtonElement;
    expect(edit.textContent).toBe("Edit Subnet or range");
    // The mark goes with the notice.
    act(() => hostRoot.unmount());
    expect(field.hasAttribute("aria-invalid")).toBe(false);
    expect(field.classList).not.toContain("ui-input--error");
    expect(field.hasAttribute("aria-describedby")).toBe(false);
  });
});
