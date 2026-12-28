import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import type { AgentSessionInfo } from "@/services/api";
import type { TabMark } from "@/utils/tabStatus";
import { AgentSessionGroups } from "./AgentSessionGroups";
import { AgentSectionLabel } from "./AgentSectionLabel";

const AGENT_ID = "agent-groups";
const OPEN_ID = "s-open";
const CLOSED_ID = "s-closed";
const DEAD_ID = "s-dead";
const EXITED_ID = "s-exited";

function session(id: string): AgentSessionInfo {
  return { sessionId: id, title: id, type: "shell", status: "running", attached: false };
}

/**
 * #8057: the agent's session groups. The "Active sessions" header carried the
 * automation lightning, and a session row put its status mark after the name
 * while tabs put it before.
 */
describe("AgentSessionGroups (#8057)", () => {
  let container: HTMLDivElement;
  let root: Root;

  const q = (testId: string) =>
    container.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

  function render(ui: React.ReactElement) {
    act(() => {
      root.render(React.createElement(TooltipProvider, { delayDuration: 0, children: ui }));
    });
  }

  function renderGroups(marks: Array<[string, TabMark]> = []) {
    const ids = [OPEN_ID, CLOSED_ID, DEAD_ID, EXITED_ID];
    render(
      React.createElement(AgentSessionGroups, {
        agentId: AGENT_ID,
        groups: {
          live: [session(OPEN_ID), session(CLOSED_ID)],
          disconnected: [session(DEAD_ID)],
          exited: [session(EXITED_ID)],
          ordered: ids.map(session),
        },
        sessionLabels: new Map(ids.map((id) => [id, id])),
        sessionNames: ids,
        openSessionTabs: new Map([[OPEN_ID, "tab-1"]]),
        openSessionStatuses: new Map<string, TabMark>([
          [OPEN_ID, { status: "connected" }],
          ...marks,
        ]),
        activeIndex: 0,
        getNodeIndex: (id: string) => ids.indexOf(id),
        getRowRef: () => () => {},
        onTreeKeyDown: vi.fn(),
        onRowFocus: vi.fn(),
        onAttach: vi.fn(),
        onReconnect: vi.fn(),
        onStop: vi.fn(),
      })
    );
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("gives Active sessions no lightning: it looks like Saved connections", () => {
    renderGroups();
    const active = q(`agent-sessions-active-label-${AGENT_ID}`)!;
    expect(active).not.toBeNull();
    expect(active.querySelector(".lucide-zap")).toBeNull();
    expect(active.querySelector("svg")).toBeNull();

    // Saved connections draws through the same header.
    const saved = document.createElement("div");
    document.body.appendChild(saved);
    const savedRoot = createRoot(saved);
    act(() => savedRoot.render(React.createElement(AgentSectionLabel, null, "Saved connections")));
    expect(saved.firstElementChild?.className).toBe(active.className);
    expect(saved.firstElementChild?.querySelector("svg")).toBeNull();
    act(() => savedRoot.unmount());
    saved.remove();
  });

  it("leaves Session ended bare when its rows ended for different reasons (#8279)", () => {
    // A row whose link dropped and one whose process exited share no icon.
    renderGroups();
    const ended = q(`agent-sessions-disconnected-label-${AGENT_ID}`)!;
    expect(ended.querySelector("svg")).toBeNull();
    expect(ended.className).toBe(q(`agent-sessions-active-label-${AGENT_ID}`)!.className);
  });

  it("marks Session ended with its rows' shared kind of end, as their tabs do (#8279)", () => {
    renderGroups([
      [DEAD_ID, { status: "disconnected", endKind: "user" }],
      [EXITED_ID, { status: "exited", endKind: "user" }],
    ]);
    const ended = q(`agent-sessions-disconnected-label-${AGENT_ID}`)!;
    expect(ended.querySelector(".lucide-unplug")).not.toBeNull();
    // The row draws the icon its tab draws.
    expect(q(`agent-session-dot-${DEAD_ID}`)!.querySelector(".lucide-unplug")).not.toBeNull();
  });

  it("never draws the unplug over rows whose link dropped (#8279)", () => {
    renderGroups([
      [DEAD_ID, { status: "disconnected", endKind: "link" }],
      [EXITED_ID, { status: "exited", endKind: "link" }],
    ]);
    const ended = q(`agent-sessions-disconnected-label-${AGENT_ID}`)!;
    expect(ended.querySelector(".lucide-unplug")).toBeNull();
    expect(ended.querySelector(".lucide-wifi-off")).not.toBeNull();
    expect(ended.querySelector(".agent-node__section-label-icon--warning")).not.toBeNull();
    const dot = q(`agent-session-dot-${DEAD_ID}`)!;
    expect(dot.querySelector(".lucide-wifi-off")).not.toBeNull();
    expect(dot.classList.contains("tab__state-dot--calm")).toBe(false);
  });

  it("sets no inline pixel padding on the headers", () => {
    renderGroups();
    for (const id of ["active", "disconnected"]) {
      expect(q(`agent-sessions-${id}-label-${AGENT_ID}`)!.getAttribute("style")).toBeNull();
    }
  });

  it("puts every row's status mark before its name, as tabs do", () => {
    renderGroups();
    for (const id of [OPEN_ID, DEAD_ID, EXITED_ID]) {
      const row = q(`agent-session-${id}`)!;
      const label = q(`agent-session-label-${id}`)!;
      const marks = row.querySelectorAll(".tab__state-dot");
      expect(marks.length, id).toBe(1);
      const mark = marks[0];
      // Immediately before the name, after the type icon.
      // The name sits in its tooltip's hover target (#8147).
      expect(mark.nextElementSibling, id).toBe(label.closest(".connection-tree__label-tip"));
      expect(mark.classList.contains("agent-node__session-mark"), id).toBe(true);
    }
  });

  it("draws each row's mark with the tab's silhouette for its state", () => {
    renderGroups();
    expect(q(`agent-session-open-${OPEN_ID}`)!.classList).toContain("tab__state-dot--connected");
    expect(q(`agent-session-dot-${DEAD_ID}`)!.classList).toContain("tab__state-dot--disconnected");
    expect(q(`agent-session-exited-${EXITED_ID}`)!.classList).toContain("tab__state-dot--exited");
  });

  it("gives a live row without an open tab no mark", () => {
    renderGroups();
    expect(q(`agent-session-${CLOSED_ID}`)!.querySelector(".tab__state-dot")).toBeNull();
  });

  /** The row's menu item text after a right-click on the row (#9172). */
  async function menuItemText(sessionId: string, item: string): Promise<string | undefined> {
    await act(async () => {
      q(`agent-session-${sessionId}`)!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true })
      );
    });
    const text = document.querySelector(
      `[data-testid="context-agent-session-${item}-${sessionId}"]`
    )?.textContent;
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    return text ?? undefined;
  }

  it("says Show tab for a session a tab here shows, Open in a tab otherwise (#9172)", async () => {
    renderGroups();
    expect(await menuItemText(OPEN_ID, "open")).toBe("Show tab");
    expect(await menuItemText(CLOSED_ID, "open")).toBe("Open in a tab");
  });

  it("tooltips each row with the saved row's lines, never a raw status (#9895)", () => {
    renderGroups();
    const title = (id: string) => q(`agent-session-${id}`)?.getAttribute("aria-description") ?? "";
    expect(title(OPEN_ID)).toBe(`${OPEN_ID}\nRunning\nLocal`);
    expect(title(EXITED_ID)).toBe(`${EXITED_ID}\nProcess exited\nLocal`);
    for (const id of [OPEN_ID, CLOSED_ID, DEAD_ID, EXITED_ID]) {
      expect(title(id)).not.toMatch(/\((running|exited|detached|shell)\)/);
    }
  });
});
