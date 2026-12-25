/**
 * A failed or unlinked service row says why under it, at rest (#8787), on the
 * sidebar's one failed-row line (`RowReasonLine`, #6160, #8333): the reason,
 * then the steps its menu lists first, the fix first, Retry only when nothing
 * else helps. A running one that fails and the states on their way keep their
 * word marks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));
vi.mock("@/services/openExternalUrl", () => ({ openExternalUrl: vi.fn() }));

import { withTooltip } from "@/test/tooltip";
import type { EmbeddedServerConfig, ServerStatus } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelStatus } from "@/types/tunnel";
import { fileServerModel, tunnelModel, type ServiceModel } from "@/utils/serviceModel";
import { ServiceListItem, type ServiceListItemProps } from "./ServiceListItem";
import { serviceRowReason } from "./serviceRowReason";

const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
const CONTEXT = { agents: [], connections: [] };
const TUNNEL: TunnelConfig = {
  id: "t",
  name: "Shop database",
  sshConnectionId: "shop",
  autoStart: false,
  reconnectOnDisconnect: false,
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 5432, remoteHost: "db", remotePort: 5432 },
  },
};
const SERVER: EmbeddedServerConfig = {
  id: "s",
  name: "Docs",
  serverType: "http",
  rootDirectory: "/srv",
  bindHost: "127.0.0.1",
  port: 8080,
  autoStart: false,
  readOnly: true,
};

const tunnelIn = (status: TunnelStatus, error = "Connection refused") =>
  tunnelModel(TUNNEL, { tunnelId: "t", status, error, stats: STATS }, CONTEXT);
const serverIn = (status: ServerStatus) =>
  fileServerModel(SERVER, { serverId: "s", status, error: "Port in use", stats: STATS }, CONTEXT);

const KIND = { type: "HTTP", listen: "http://localhost:8080" };
const onAction = vi.fn<ServiceListItemProps["onAction"]>();

let container: HTMLDivElement;
let root: Root;

function render(model: ServiceModel, props: Partial<ServiceListItemProps> = {}) {
  act(() => {
    root.render(
      withTooltip(
        <ServiceListItem
          model={model}
          tooltip={KIND}
          onAction={onAction}
          rowProps={{ tabIndex: 0, role: "treeitem", "aria-level": 2 }}
          {...props}
        />
      )
    );
  });
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const stepLabels = (testId: string) =>
  Array.from(q(testId)?.querySelectorAll("button") ?? []).map((b) => b.textContent);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  onAction.mockReset();
});

describe("a service row's reason line (#8787)", () => {
  it("a failed tunnel says why under it, with the fix first, then the other steps", () => {
    const onNextStep = vi.fn();
    const fix = { id: "editConnection" as const, label: "Edit connection", fix: true };
    const other = { id: "openTerminal" as const, label: "Open terminal" };
    const model = { ...tunnelIn("error"), reason: "Login refused", nextSteps: [other, fix] };
    render(model, { onNextStep });

    const line = q("tunnel-reason-line-t")!;
    expect(line).not.toBeNull();
    expect(line.getAttribute("data-state")).toBe("error");
    expect(line.textContent).toContain("Login refused");
    expect(stepLabels("tunnel-reason-steps-t")).toEqual(["Edit connection", "Open terminal"]);
    // The row still describes the reason to a screen reader.
    expect(q("tunnel-item-t")!.getAttribute("aria-description")).toContain("Login refused");

    act(() => q("tunnel-reason-step-editConnection-t")!.click());
    expect(onNextStep).toHaveBeenCalledWith(fix);
  });

  it("without a fix, Retry follows the other steps", () => {
    const check = { id: "openTerminal" as const, label: "Open terminal" };
    render({ ...serverIn("error"), nextSteps: [check] }, { onNextStep: vi.fn() });
    expect(stepLabels("server-reason-steps-s")).toEqual(["Open terminal", "Retry"]);
  });

  it("Retry is the line's step only when nothing else helps", () => {
    const model = { ...serverIn("error"), nextSteps: [] };
    render(model, { onNextStep: vi.fn() });
    expect(q("server-reason-line-s")!.textContent).toContain("Port in use");
    expect(stepLabels("server-reason-steps-s")).toEqual(["Retry"]);
    act(() => q("server-reason-step-retry-s")!.click());
    expect(onAction).toHaveBeenCalledWith("retry");
  });

  it("an unlinked tunnel says its connection was deleted, and what links it", () => {
    const model = tunnelModel(
      TUNNEL,
      { tunnelId: "t", status: "missingConnection", stats: STATS },
      CONTEXT
    );
    expect(model.state).toBe("needsConnection");
    render(model, { onNextStep: vi.fn() });
    const line = q("tunnel-reason-line-t")!;
    expect(line.textContent).toContain(model.reason);
    expect(stepLabels("tunnel-reason-steps-t")).toEqual(model.nextSteps.map((s) => s.label));
  });

  it("the steps are reached from their row only (#8593)", () => {
    const model = { ...serverIn("error"), nextSteps: [] };
    render(model, { rowProps: { tabIndex: -1, role: "treeitem", "aria-level": 2 } });
    expect(q("server-reason-step-retry-s")!.tabIndex).toBe(-1);
    render(model);
    expect(q("server-reason-step-retry-s")!.getAttribute("tabindex")).toBeNull();
  });

  it.each([
    ["running", () => tunnelIn("connected")],
    ["starting", () => tunnelIn("connecting")],
    ["stopped", () => tunnelIn("disconnected")],
  ])("a %s row draws no line", (_state, make) => {
    render(make(), { onNextStep: vi.fn() });
    expect(q("tunnel-reason-line-t")).toBeNull();
  });

  it("serviceRowReason leaves a running row that fails on its warning mark", () => {
    const model: ServiceModel = { ...tunnelIn("connected"), health: "failing", reason: "No" };
    expect(serviceRowReason(model, [])).toBeUndefined();
  });
});
