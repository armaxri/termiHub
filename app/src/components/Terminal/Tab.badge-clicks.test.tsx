/**
 * A click on a tab badge is a click on the tab (#9033): it selects the tab
 * and opens the badge's menu, which names what the badge means and offers its
 * action. Nothing stops (recording, logging, automation) or resets (text size)
 * on the click itself; the action in the menu still does, and a text size
 * reset offers Undo.
 */
import { describe, it, expect, afterEach, vi, type Mock } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Tab } from "./Tab";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab } from "@/types/terminal";
import type { RunningAutomationInfo } from "@/utils/automationTabBadge";
import { useAppStore } from "@/store/appStore";
import { showUndoToast } from "@/utils/undoableDelete";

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

vi.mock("@/utils/undoableDelete", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/undoableDelete")>()),
  showUndoToast: vi.fn(() => "undo-toast"),
}));

const tab: TerminalTab = {
  id: "t1",
  sessionId: "sess-1",
  title: "bash",
  connectionType: "local",
  contentType: "terminal",
  config: { type: "local", config: {} },
  panelId: "panel-1",
  isActive: false,
};

const running: RunningAutomationInfo = {
  name: "Deploy",
  progress: "2/5",
  progressText: "step 2 of 5",
  waiting: false,
  stop: { kind: "macro" },
};

let root: Root | null = null;

type Handler = Mock<() => void>;

interface Handlers {
  onActivate: Handler;
  onStopRecording: Handler;
  onStopLogging: Handler;
  onStopAutomation: Handler;
}

function renderTab(): Handlers {
  const h: Handlers = {
    onActivate: vi.fn<() => void>(),
    onStopRecording: vi.fn<() => void>(),
    onStopLogging: vi.fn<() => void>(),
    onStopAutomation: vi.fn<() => void>(),
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => {
    root!.render(
      <TooltipProvider delayDuration={0}>
        <Tab
          tab={tab}
          onActivate={h.onActivate}
          onClose={() => {}}
          isRecording
          onStopRecording={h.onStopRecording}
          logging={{ path: "/logs/sessions/bash-1.log" }}
          onStopLogging={h.onStopLogging}
          runningAutomation={running}
          onStopAutomation={h.onStopAutomation}
        />
      </TooltipProvider>
    );
  });
  return h;
}

const at = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const BADGES = [
  ["tab-recording-badge-t1", "onStopRecording", "Stop recording"],
  ["tab-logging-badge-t1", "onStopLogging", "Stop logging"],
  ["tab-automation-badge-t1", "onStopAutomation", "Stop automation"],
] as const;

describe("Tab — badge clicks select the tab (#9033)", () => {
  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    act(() => useAppStore.getState().setTabTextSize("t1", null));
    vi.mocked(showUndoToast).mockClear();
  });

  it.each(BADGES)("a click on %s selects the tab and stops nothing", (badge, stop) => {
    const h = renderTab();
    act(() => at(badge)!.click());
    expect(h.onActivate).toHaveBeenCalledTimes(1);
    expect(h[stop]).not.toHaveBeenCalled();
  });

  it.each(BADGES)("%s's menu names it and stops through its action", (badge, stop, action) => {
    const h = renderTab();
    act(() => at(badge)!.click());
    const menu = at(`${badge}-menu`);
    expect(menu).not.toBeNull();
    expect(menu!.textContent).toContain(at(badge)!.getAttribute("aria-label")!);
    expect(at(`${badge}-action`)!.textContent).toContain(action);
    act(() => at(`${badge}-action`)!.click());
    expect(h[stop]).toHaveBeenCalledTimes(1);
  });

  it("a click on the text size badge selects the tab and keeps the size", () => {
    useAppStore.getState().setTabTextSize("t1", 18);
    const h = renderTab();
    act(() => at("tab-text-size-badge-t1")!.click());
    expect(h.onActivate).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().tabTextSize["t1"]).toBe(18);
  });

  it("the text size menu resets the size and Undo restores it", () => {
    useAppStore.getState().setTabTextSize("t1", 18);
    renderTab();
    act(() => at("tab-text-size-badge-t1")!.click());
    const action = at("tab-text-size-badge-t1-action")!;
    expect(action.textContent).toMatch(/^Reset to \d+ px$/);
    act(() => action.click());
    expect(useAppStore.getState().tabTextSize["t1"]).toBeUndefined();
    expect(showUndoToast).toHaveBeenCalledTimes(1);
    const [, opts] = vi.mocked(showUndoToast).mock.calls[0];
    act(() => opts.onUndo());
    expect(useAppStore.getState().tabTextSize["t1"]).toBe(18);
  });
});
