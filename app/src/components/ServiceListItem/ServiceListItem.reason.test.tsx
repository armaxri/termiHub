/**
 * A failed or unlinked service row says why under it, at rest (#8787), on the
 * sidebar's one failed-row line (`RowReasonLine`, #6160, #8333): the reason,
 * then the steps its menu lists first, the fix first, Retry only when nothing
 * else helps. A running one that fails says it too, in the warning tone (#9037);
 * the states on their way keep their word marks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));
vi.mock("@/services/openExternalUrl", () => ({ openExternalUrl: vi.fn() }));

import { checkA11y } from "@/test/axe";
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

  it("under its tree row the line is pointer-only: the row says it, its menu offers the steps (#9338)", () => {
    const model = { ...serverIn("error"), nextSteps: [] };
    render(model);
    const line = q("server-reason-line-s")!;
    expect(line.getAttribute("aria-hidden")).toBe("true");
    expect(q("server-reason-step-retry-s")!.tabIndex).toBe(-1);
    expect(q("server-item-s")!.getAttribute("aria-description")).toContain("Port in use");
  });

  it("a tree holding a failed row with its reason line passes axe (#9338)", async () => {
    const model = { ...serverIn("error"), nextSteps: [] };
    act(() => {
      root.render(
        withTooltip(
          <div role="tree" aria-label="Services">
            <ServiceListItem
              model={model}
              tooltip={KIND}
              onAction={onAction}
              rowProps={{ tabIndex: 0, role: "treeitem", "aria-level": 1 }}
            />
          </div>
        )
      );
    });
    expect(q("server-reason-line-s")).not.toBeNull();
    expect(await checkA11y(container)).toHaveNoViolations();
  });

  it.each([
    ["running", () => tunnelIn("connected")],
    ["starting", () => tunnelIn("connecting")],
    ["stopped", () => tunnelIn("disconnected")],
  ])("a %s row draws no line", (_state, make) => {
    render(make(), { onNextStep: vi.fn() });
    expect(q("tunnel-reason-line-t")).toBeNull();
  });
});

describe("a running row that fails says why under it (#9037)", () => {
  const STATS_REFUSED = { ...STATS, refused: 3, lastRefusedMs: Date.UTC(2026, 11, 26, 14, 20) };
  const failing = (): ServiceModel => {
    const edit = { id: "edit" as const, label: "Edit what to reach" };
    return {
      ...tunnelIn("connected"),
      health: "failing",
      reason: "db:5432 refused the connection.",
      nextSteps: [edit],
    };
  };

  it("draws the shared reason line in the warning tone, led by its fix", () => {
    const onNextStep = vi.fn();
    const model = failing();
    render(model, { onNextStep });

    const line = q("tunnel-reason-line-t")!;
    expect(line).not.toBeNull();
    expect(line.getAttribute("data-state")).toBe("warning");
    expect(line.textContent).toContain("db:5432 refused the connection.");
    expect(stepLabels("tunnel-reason-steps-t")).toEqual(["Edit what to reach"]);
    // It runs: Retry is never offered, and the row keeps its warning mark.
    expect(q("tunnel-reason-step-retry-t")).toBeNull();
    expect(q("tunnel-reason-t")!.className).toContain("tree-row-mark--warning");

    act(() => q("tunnel-reason-step-edit-t")!.click());
    expect(onNextStep).toHaveBeenCalledWith(model.nextSteps[0]);
  });

  it("a tunnel whose target refuses gets its line from the model", () => {
    const model = tunnelModel(
      TUNNEL,
      { tunnelId: "t", status: "connected", stats: STATS_REFUSED },
      CONTEXT
    );
    expect(model.health).toBe("failing");
    render(model, { onNextStep: vi.fn() });
    const line = q("tunnel-reason-line-t")!;
    expect(line.getAttribute("data-state")).toBe("warning");
    expect(line.textContent).toContain(model.reason);
    expect(stepLabels("tunnel-reason-steps-t")[0]).toBe("Edit what to reach");
  });

  it("serviceRowReason leads with serviceLeadStep and offers no Retry", () => {
    const model = failing();
    const other = { id: "openTerminal" as const, label: "Open terminal" };
    const reason = serviceRowReason(model, [other, ...model.nextSteps]);
    expect(reason?.tone).toBe("warning");
    expect(reason?.steps.map((s) => s.id)).toEqual(["edit", "openTerminal"]);
  });
});

describe("a nested service row's reason line keeps the row's indent (#9313)", () => {
  /** The row button's left padding and the line's extra indent, at `level`. */
  function indentsAt(level: number) {
    const model = { ...serverIn("error"), nextSteps: [] };
    render(model, { rowProps: { tabIndex: 0, role: "treeitem", "aria-level": level } });
    const row = q("server-item-s")!;
    const line = q("server-reason-line-s")!;
    return {
      row: parseFloat(row.style.paddingLeft),
      line: parseFloat(line.style.getPropertyValue("--row-reason-depth-indent") || "0"),
    };
  }

  it("at the top level the line keeps the hints' indent", () => {
    expect(indentsAt(2).line).toBe(0);
    expect(q("server-reason-line-s")!.getAttribute("style")).toBeNull();
  });

  it.each([3, 4, 5])("at aria-level %i it moves right as far as its row does", (level) => {
    const top = indentsAt(2);
    const nested = indentsAt(level);
    expect(nested.row - top.row).toBeGreaterThan(0);
    expect(nested.line).toBe(nested.row - top.row);
  });

  it("the shared line's CSS adds the depth to its indent", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const css = readFileSync(
      join(process.cwd(), "app/src/components/Sidebar/ConnectionList.css"),
      "utf8"
    );
    const rule = css.match(/\.agent-node__reason \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain(
      "padding-left: calc(var(--spacing-xl) + var(--row-reason-depth-indent, 0px));"
    );
  });
});
