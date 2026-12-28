/**
 * A logging tab is marked whether or not it is shown (#8817), with the same
 * shared badge as recording: a click opens its menu with the stop, and the tab's context
 * menu shows "Log session output" ticked (#9750), which stops it for the keyboard.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Tab } from "./Tab";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab } from "@/types/terminal";
import { useSessionLoggingStore, type SessionLogInfo } from "@/store/sessionLoggingState";

const logActions = vi.hoisted(() => ({
  startSessionLogging: vi.fn(() => Promise.resolve()),
  stopSessionLogging: vi.fn(() => Promise.resolve()),
}));
vi.mock("./sessionLoggingActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sessionLoggingActions")>()),
  ...logActions,
}));

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

const tab: TerminalTab = {
  id: "t1",
  sessionId: "sess-1",
  title: "bash",
  connectionType: "local",
  contentType: "terminal",
  config: { type: "local", config: {} },
  panelId: "panel-1",
  // A background tab: the toolbar chip is not about it.
  isActive: false,
};

let root: Root | null = null;

function renderTab(logging: SessionLogInfo | null | undefined, onStopLogging = vi.fn()) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => {
    root!.render(
      <TooltipProvider delayDuration={0}>
        <Tab
          tab={tab}
          onActivate={() => {}}
          onClose={() => {}}
          logging={logging}
          onStopLogging={onStopLogging}
        />
      </TooltipProvider>
    );
  });
  return onStopLogging;
}

const badge = () =>
  document.querySelector('[data-testid="tab-logging-badge-t1"]') as HTMLElement | null;

describe("Tab — logging mark (#8817)", () => {
  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it("marks a background tab that logs, naming the transcript", () => {
    renderTab({ path: "/logs/sessions/bash-1.log" });
    expect(badge()).not.toBeNull();
    expect(badge()!.getAttribute("aria-label")).toBe(
      "Logging this session's output to “bash-1.log”"
    );
    // The same shared badge as recording.
    expect(badge()!.classList.contains("tab__stop-badge")).toBe(true);
  });

  it("draws nothing while the tab does not log", () => {
    renderTab(undefined);
    expect(badge()).toBeNull();
  });

  it("stops logging only from the badge's menu (#9033)", () => {
    const onStop = renderTab({ path: "/logs/sessions/bash-1.log" });
    act(() => badge()!.click());
    expect(onStop).not.toHaveBeenCalled();
    act(() =>
      document.querySelector<HTMLElement>('[data-testid="tab-logging-badge-t1-action"]')!.click()
    );
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("turns to the failing tone with the reason", () => {
    renderTab({ path: "/logs/sessions/bash-1.log", writeError: "disk full" });
    expect(badge()!.classList.contains("tab__logging-badge--failing")).toBe(true);
    expect(badge()!.getAttribute("aria-label")).toContain("disk full");
  });

  it("ticks Log session output in the tab's context menu, which stops this session's log", () => {
    useSessionLoggingStore.setState({ sessions: new Set(["sess-1"]) });
    renderTab({ path: "/logs/sessions/bash-1.log" });
    act(() => {
      document
        .querySelector('[data-testid="tab-t1"]')!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    // Logging sits in the Session submenu (#9750).
    act(() => document.querySelector<HTMLElement>('[data-testid="tab-context-session"]')!.click());
    const item = document.querySelector(
      '[data-testid="tab-context-logging"]'
    ) as HTMLElement | null;
    expect(item?.textContent).toContain("Log session output");
    expect(item?.getAttribute("aria-checked")).toBe("true");
    act(() => item!.click());
    expect(logActions.stopSessionLogging).toHaveBeenCalledWith("sess-1");
    useSessionLoggingStore.setState({ sessions: new Set() });
  });
});
