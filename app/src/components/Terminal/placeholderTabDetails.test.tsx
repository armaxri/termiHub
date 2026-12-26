/**
 * #9020: the agent-error and deleted-connection placeholder tabs show their
 * details in the shared details list the changed-connection prompt uses
 * (#8466): left-aligned body text that wraps only at spaces, never the old
 * right-aligned monospace rows that broke names and sentences mid-word. The
 * deleted connection's workspace note is a line of body text under the list.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/store/agentsBridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/agentsBridge")>()),
  currentAgentsView: () => ({ remoteAgents: [] }),
}));

import { useAppStore } from "@/store/appStore";
import { setActiveWorkspaceLocal } from "@/services/workspaceSettings";
import { withTooltip } from "@/test/tooltip";
import type { AgentErrorMeta } from "@/types/terminal";
import { AgentErrorTab } from "./AgentErrorTab";

const LONG_NAME = "Production database replica in the datacenter";

const agentMeta: AgentErrorMeta = {
  agentId: "agent-1",
  agentName: "Build box",
  definitionId: "def-1",
  definitionName: LONG_NAME,
  error: "the agent host refused the connection",
};

const deletedMeta: AgentErrorMeta = {
  ...agentMeta,
  error: "The saved connection was deleted",
  deletedConnection: { connectionRef: "Prod/old db" },
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  act(() => setActiveWorkspaceLocal(null));
  useAppStore.setState(useAppStore.getInitialState());
});

function render(meta: AgentErrorMeta) {
  act(() => root.render(withTooltip(<AgentErrorTab tabId="t1" meta={meta} isVisible />)));
}

const labels = () =>
  [...container.querySelectorAll(".ui-details__row dt")].map((e) => e.textContent);

describe("placeholder tab details (#9020)", () => {
  it("the agent-error tab shows the shared details list", () => {
    render(agentMeta);
    const list = container.querySelector("dl.ui-details");
    expect(list).not.toBeNull();
    expect(labels()).toEqual(["Agent", "Connection", "Reason"]);
    expect(container.querySelector(".agent-error-tab__value")).toBeNull();
    const reason = [...container.querySelectorAll(".ui-details__row dd")][2];
    expect(reason.classList.contains("ui-details__value--error")).toBe(true);
    // The tab's description still points at its details.
    const describedBy = container
      .querySelector("[aria-describedby]")
      ?.getAttribute("aria-describedby");
    expect(describedBy?.split(" ")).toContain(list!.id);
  });

  it("the deleted-connection tab shows the shared details list", () => {
    render(deletedMeta);
    expect(container.querySelector('[data-testid="deleted-connection-tab"]')).not.toBeNull();
    expect(container.querySelector("dl.ui-details")).not.toBeNull();
    expect(labels()).toEqual(["Connection", "Reason"]);
    expect(container.querySelector(".agent-error-tab__value")).toBeNull();
    const reason = container.querySelector('[data-testid="deleted-connection-reason"]');
    expect(reason?.tagName).toBe("DD");
    expect(reason?.classList.contains("ui-details__value--error")).toBe(true);
  });

  it("the workspace note is a body line under the details, not a value cell", () => {
    useAppStore.setState({
      workspaces: [{ id: "ws-rn", name: "Release night", connectionCount: 2 }],
    } as never);
    act(() => setActiveWorkspaceLocal({ id: "ws-rn", name: "Release night" } as never));
    render(deletedMeta);
    const note = container.querySelector('[data-testid="deleted-connection-workspace-note"]');
    expect(note?.textContent).toBe(
      "“Release night” keeps the deleted connection until you update it"
    );
    expect(note?.tagName).toBe("P");
    expect(note?.closest("dl")).toBeNull();
    expect(labels()).toEqual(["Connection", "Reason"]);
  });
});

describe("placeholder tab styles (#9020)", () => {
  const css = readFileSync(join(__dirname, "AgentErrorTab.css"), "utf8");

  it("never breaks a word, right-aligns a value or sets the tab in monospace", () => {
    expect(css).not.toMatch(/break-all/);
    expect(css).not.toMatch(/text-align:\s*right/);
    expect(css).not.toMatch(/font-family:\s*var\(--font-mono\)/);
  });
});
