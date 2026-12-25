/**
 * A folder shared for now is removed when termiHub closes (#8791): its row says
 * so at rest with the shared "Temporary" word mark, in every state, so it never
 * reads as a permanent server. The row's tooltip says it once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));
vi.mock("@/services/openExternalUrl", () => ({ openExternalUrl: vi.fn() }));

import { withTooltip } from "@/test/tooltip";
import type { EmbeddedServerConfig, ServerStatus } from "@/types/embeddedServer";
import { fileServerModel, type ServiceModel } from "@/utils/serviceModel";
import { ServiceListItem, type ServiceListItemProps } from "./ServiceListItem";
import { serviceRowTooltip } from "./serviceRowTooltip";

const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
const CONTEXT = { agents: [], connections: [] };
const SERVER: EmbeddedServerConfig = {
  id: "s",
  name: "Builds",
  serverType: "http",
  rootDirectory: "/srv/builds",
  bindHost: "127.0.0.1",
  port: 8080,
  autoStart: false,
  readOnly: true,
};

const serverIn = (status: ServerStatus | undefined, temporary: boolean) =>
  fileServerModel(
    { ...SERVER, temporary },
    status && { serverId: "s", status, stats: STATS },
    CONTEXT
  );

const KIND = { type: "HTTP", listen: "http://localhost:8080" };
const onAction = vi.fn<ServiceListItemProps["onAction"]>();

let container: HTMLDivElement;
let root: Root;

function render(model: ServiceModel) {
  act(() => {
    root.render(
      withTooltip(
        <ServiceListItem
          model={model}
          tooltip={KIND}
          onAction={onAction}
          rowProps={{ tabIndex: 0, role: "treeitem", "aria-level": 2 }}
        />
      )
    );
  });
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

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

describe("a folder shared for now (#8791)", () => {
  it.each([
    ["running", "running" as const],
    ["stopped", undefined],
  ])("shows the Temporary word mark while %s", (_label, status) => {
    render(serverIn(status, true));
    const mark = q("server-temporary-s");
    expect(mark).not.toBeNull();
    expect(mark!.textContent).toBe("Temporary");
    expect(mark!.classList.contains("tree-row-mark--word")).toBe(true);
    // What it says: the word first, then that it is removed.
    const label = mark!.getAttribute("aria-label")!;
    expect(label.startsWith("Temporary")).toBe(true);
    expect(label).toContain("Removed when termiHub closes");
  });

  it("running, it keeps its green dot beside the word", () => {
    render(serverIn("running", true));
    expect(q("server-temporary-s")!.querySelector(".status-dot")).not.toBeNull();
  });

  it("a permanent server shows no Temporary mark", () => {
    render(serverIn("running", false));
    expect(q("server-temporary-s")).toBeNull();
    render(serverIn(undefined, false));
    expect(q("server-temporary-s")).toBeNull();
  });

  it("an error keeps its failure mark and says it is removed in the tooltip", () => {
    render(serverIn("error", true));
    expect(q("server-temporary-s")).toBeNull();
    const marks = Array.from(document.querySelectorAll(".tree-row-mark"));
    expect(marks.some((m) => m.getAttribute("aria-label")?.includes("Removed when"))).toBe(true);
  });

  it("the row's tooltip says it once, even with a description of its own", () => {
    for (const status of ["running", undefined] as const) {
      const model = { ...serverIn(status, true), description: "Nightly builds" };
      const lines = serviceRowTooltip(model, KIND).join("\n");
      expect(lines.match(/Removed when termiHub closes/g)).toHaveLength(1);
      expect(lines).toContain("Nightly builds");
    }
  });
});
