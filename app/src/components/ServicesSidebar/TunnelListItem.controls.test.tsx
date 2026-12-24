/**
 * Run controls and marks on tunnel rows (#5852, #8114): the row's Start / Stop
 * / Retry is its one hover action beside the "…"; its one mark names its state.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TunnelListItem } from "./TunnelListItem";
import { NO_CONTEXT } from "@/test/serviceContext";
import { withTooltip } from "@/test/tooltip";
import type { TunnelConfig, TunnelState, TunnelStatus } from "@/types/tunnel";

const TUNNEL: TunnelConfig = {
  id: "tun-1",
  name: "Prod DB",
  sshConnectionId: "ssh-1",
  autoStart: false,
  reconnectOnDisconnect: false,
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 5432, remoteHost: "db", remotePort: 5432 },
  },
};

const noop = () => {};
let container: HTMLDivElement;
let root: Root;

function render(status?: TunnelStatus) {
  const state = status ? ({ tunnelId: "tun-1", status, error: "boom" } as TunnelState) : undefined;
  act(() => {
    root.render(
      withTooltip(
        <TunnelListItem
          tunnel={TUNNEL}
          state={state}
          context={NO_CONTEXT}
          onStart={noop}
          onStop={noop}
          onReconnect={noop}
          onEdit={noop}
          onDuplicate={noop}
          onDelete={noop}
          onUsePort={vi.fn()}
        />
      )
    );
  });
}

const q = (sel: string) => container.querySelector<HTMLElement>(sel);
/** The run control: the row's one hover action (#8114). */
const runLabels = () =>
  Array.from(container.querySelectorAll(".connection-tree__connect[aria-label]")).map((b) =>
    b.getAttribute("aria-label")
  );
/** The row's one mark, and what it says. */
const marks = () =>
  Array.from(container.querySelectorAll(".tree-row-mark")).map((m) => m.getAttribute("aria-label"));

describe("TunnelListItem — run control and its one mark (#5852, #8114)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each<[TunnelStatus | undefined, string, string | undefined]>([
    [undefined, "Start", undefined],
    ["disconnected", "Start", undefined],
    ["connecting", "Cancel start", "Starting"],
    ["connected", "Stop", "Running"],
    ["reconnecting", "Stop", "Reconnecting"],
    ["error", "Retry", "Error"],
    ["waiting", "Don't start", "Waiting"],
    ["notReachable", "Stop when back", "Offline"],
  ])("status %s: the run control is %s and the mark says %s", (status, control, mark) => {
    render(status);
    expect(runLabels()).toEqual([control]);
    const said = marks();
    expect(said.length).toBeLessThanOrEqual(1);
    if (mark) expect(said[0]).toMatch(new RegExp(`^${mark}`));
    else expect(said).toEqual([]);
  });

  it("stopping has no run control: it was pressed already", () => {
    render("stopping");
    expect(runLabels()).toEqual([]);
    expect(q('[data-testid="tunnel-status-tun-1"]')!.getAttribute("aria-label")).toMatch(
      /^Stopping/
    );
  });

  it("shows the run control and the menu on hover only, out of the tab order", () => {
    render("connected");
    const run = q(".connection-tree__connect")!;
    expect(run.classList.contains("ui-row-actions")).toBe(true);
    expect(run.getAttribute("tabindex")).toBe("-1");
    expect(q('[data-testid="tunnel-more-tun-1"]')).not.toBeNull();
  });

  it("an errored row offers Retry as the run control, and says why in its mark", () => {
    render("error");
    expect(q('[data-testid="tunnel-retry-tun-1"]')!.getAttribute("aria-label")).toBe("Retry");
    expect(q('[data-testid="tunnel-reason-tun-1"]')!.getAttribute("aria-label")).toContain("boom");
  });

  it("a tunnel whose SSH connection was deleted runs Choose connection, not Start", () => {
    render("missingConnection");
    // Its fix is the run control (#8415): Start would fail again.
    expect(runLabels()).toEqual(["Choose connection"]);
    expect(q('[data-testid="tunnel-start-tun-1"]')).toBeNull();
    expect(q('[data-testid="tunnel-status-tun-1"]')!.getAttribute("aria-label")).toMatch(
      /^Unlinked · Its SSH connection was deleted/
    );
  });
});
