import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  AgentRunningSessionsDialog,
  RUNNING_SESSIONS_UNSUPPORTED_REASON,
} from "./AgentRunningSessionsDialog";
import type { AgentHostSessionInfo, AgentHostSessionsResult } from "@/services/api";
import * as api from "@/services/api";
import { TooltipProvider } from "@/components/ui";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    ...actual,
    listAgentHostSessions: vi.fn(),
    takeOverAgentSession: vi.fn(),
    closeAgentSession: vi.fn(),
  };
});
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const mockedList = vi.mocked(api.listAgentHostSessions);
const mockedTakeOver = vi.mocked(api.takeOverAgentSession);
const mockedClose = vi.mocked(api.closeAgentSession);

let container: HTMLDivElement;
let root: Root;

function session(
  id: string,
  holder: AgentHostSessionInfo["holder"],
  title = `Shell ${id}`
): AgentHostSessionInfo {
  return {
    sessionId: id,
    title,
    type: "local",
    status: "running",
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    lastActivity: new Date().toISOString(),
    holder,
    definitionId: null,
  };
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function renderDialog(result: AgentHostSessionsResult | Error) {
  if (result instanceof Error) mockedList.mockRejectedValue(result);
  else mockedList.mockResolvedValue(result);
  const onOpenChange = vi.fn();
  const onOpenSession = vi.fn();
  await act(async () => {
    root.render(
      <TooltipProvider>
        <AgentRunningSessionsDialog
          open
          onOpenChange={onOpenChange}
          agentId="agent-1"
          agentName="build-box"
          onOpenSession={onOpenSession}
        />
      </TooltipProvider>
    );
  });
  return { onOpenChange, onOpenSession };
}

async function click(el: HTMLElement | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    el!.click();
  });
}

describe("AgentRunningSessionsDialog (#3369)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("lists running sessions with who holds each", async () => {
    await renderDialog({
      supported: true,
      sessions: [session("a", "none"), session("b", "other"), session("c", "self")],
    });

    expect(mockedList).toHaveBeenCalledWith("agent-1");
    // The holder is the shared mark, named by its words (#9172).
    expect(q("running-session-holder-a")?.getAttribute("aria-label")).toBe("Unattached");
    expect(q("running-session-holder-b")?.getAttribute("aria-label")).toBe(
      "Open in another termiHub"
    );
    expect(q("running-session-holder-c")?.getAttribute("aria-label")).toBe("Open in this termiHub");
    // Unattached / own sessions open directly; another desktop's needs a takeover.
    expect(q("running-session-open-a")).not.toBeNull();
    expect(q("running-session-takeover-a")).toBeNull();
    expect(q("running-session-takeover-b")).not.toBeNull();
    expect(q("running-session-open-b")).toBeNull();
  });

  describe("reads as the sidebar's session rows (#9172)", () => {
    const rows = () =>
      renderDialog({
        supported: true,
        sessions: [session("a", "none"), session("b", "other"), session("c", "self")],
      });

    it("draws the holder with the sidebar's shared marks, not coloured words", async () => {
      await rows();
      // Shown here: the open tab's mark, as on an Active sessions row.
      expect(q("running-session-holder-c")!.classList).toContain("tab__state-dot--connected");
      // Held by another termiHub: the taken-over tab's mark.
      expect(q("running-session-holder-b")!.classList).toContain("tab__state-dot--evicted");
      // Nobody shows it: the background session's ∞ mark.
      expect(q("running-session-holder-a")!.classList).toContain("tree-row-mark");
      expect(q("running-session-holder-a")!.getAttribute("data-run-state")).toBe("running");
      for (const id of ["a", "b", "c"]) {
        const mark = q(`running-session-holder-${id}`)!;
        expect(mark.getAttribute("role")).toBe("img");
        expect(mark.textContent).toBe("");
        expect(mark.className).not.toMatch(/running-sessions__holder/);
      }
    });

    it("says the sidebar's verbs, by who holds the session", async () => {
      await rows();
      expect(q("running-session-open-c")?.textContent).toBe("Show tab");
      expect(q("running-session-open-a")?.textContent).toBe("Open in a tab");
      expect(q("running-session-takeover-b")?.textContent).toBe("Take over…");
      for (const id of ["a", "b", "c"]) {
        expect(q(`running-session-stop-${id}`)?.textContent).toBe("Stop session…");
      }
    });

    it("never says Open twice in a row", async () => {
      await rows();
      for (const id of ["a", "b", "c"]) {
        const text = q(`running-session-${id}`)!.textContent ?? "";
        expect(text.match(/Open/g)?.length ?? 0).toBeLessThanOrEqual(1);
      }
      // The session open here offers no bare "Open" beside "Open in this termiHub".
      expect(q("running-session-c")!.textContent).not.toContain("Open");
    });
  });

  it("opens an unattached session without a takeover", async () => {
    const { onOpenChange, onOpenSession } = await renderDialog({
      supported: true,
      sessions: [session("a", "none")],
    });

    await click(q("running-session-open-a"));

    expect(onOpenSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "a" }));
    expect(mockedTakeOver).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("takes over a session held by another desktop only after confirming", async () => {
    mockedTakeOver.mockResolvedValue(undefined);
    const { onOpenSession } = await renderDialog({
      supported: true,
      sessions: [session("b", "other")],
    });

    await click(q("running-session-takeover-b"));
    expect(q("running-session-takeover-confirm-dialog")).not.toBeNull();
    expect(mockedTakeOver).not.toHaveBeenCalled();

    await click(q("running-session-takeover-confirm-confirm"));

    expect(mockedTakeOver).toHaveBeenCalledWith("agent-1", "b");
    expect(onOpenSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "b" }));
    // The takeover happens before the tab is opened.
    expect(mockedTakeOver.mock.invocationCallOrder[0]).toBeLessThan(
      onOpenSession.mock.invocationCallOrder[0]
    );
  });

  it("does not take over when the confirm is cancelled", async () => {
    const { onOpenSession } = await renderDialog({
      supported: true,
      sessions: [session("b", "other")],
    });

    await click(q("running-session-takeover-b"));
    await click(q("running-session-takeover-confirm-cancel"));

    expect(mockedTakeOver).not.toHaveBeenCalled();
    expect(onOpenSession).not.toHaveBeenCalled();
  });

  it("does not open the session when the takeover fails", async () => {
    mockedTakeOver.mockRejectedValue(new Error("Session not found"));
    const { onOpenSession } = await renderDialog({
      supported: true,
      sessions: [session("b", "other")],
    });

    await click(q("running-session-takeover-b"));
    await click(q("running-session-takeover-confirm-confirm"));

    expect(mockedTakeOver).toHaveBeenCalled();
    expect(onOpenSession).not.toHaveBeenCalled();
  });

  it("explains why the list is unavailable on an older agent", async () => {
    await renderDialog({ supported: false, sessions: [] });

    const el = q("running-sessions-unsupported");
    expect(el).not.toBeNull();
    expect(el?.textContent).toContain(RUNNING_SESSIONS_UNSUPPORTED_REASON);
    expect(q("running-sessions-list")).toBeNull();
  });

  it("shows an empty state and a listing error", async () => {
    await renderDialog({ supported: true, sessions: [] });
    expect(q("running-sessions-empty")).not.toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    await renderDialog(new Error("Agent connection lost"));
    expect(q("running-sessions-error")?.textContent).toContain("Agent connection lost");
  });

  it("says Couldn't list with the reason and retries from the error (#7124)", async () => {
    await renderDialog(new Error("Agent connection lost"));
    expect(q("running-sessions-error")?.textContent).toContain("Couldn't list running sessions");
    mockedList.mockResolvedValue({ supported: true, sessions: [session("a", "none")] });
    await click(q("running-sessions-retry"));
    expect(mockedList).toHaveBeenCalledTimes(2);
    expect(q("running-session-a")).not.toBeNull();
  });

  describe("Stop (#7124)", () => {
    beforeEach(() => {
      mockedClose.mockResolvedValue(undefined);
      mockedTakeOver.mockResolvedValue(undefined);
    });

    it("offers Stop on every row", async () => {
      await renderDialog({
        supported: true,
        sessions: [session("a", "none"), session("b", "other"), session("c", "self")],
      });
      for (const id of ["a", "b", "c"]) expect(q(`running-session-stop-${id}`)).not.toBeNull();
    });

    it("stops an unattached session after the background-session confirm", async () => {
      await renderDialog({ supported: true, sessions: [session("a", "none", "nightly build")] });
      await click(q("running-session-stop-a"));
      const dialog = q("confirm-stop-session-dialog");
      expect(dialog?.textContent).toContain("Stop “nightly build”?");
      expect(mockedClose).not.toHaveBeenCalled();

      await click(q("confirm-stop-session-confirm"));
      expect(mockedClose).toHaveBeenCalledWith("agent-1", "a");
      expect(mockedTakeOver).not.toHaveBeenCalled();
      expect(q("running-session-a")).toBeNull();
    });

    it("keeps the session when the confirm is cancelled", async () => {
      await renderDialog({ supported: true, sessions: [session("a", "none")] });
      await click(q("running-session-stop-a"));
      await click(q("confirm-stop-session-cancel"));
      expect(mockedClose).not.toHaveBeenCalled();
      expect(q("running-session-a")).not.toBeNull();
    });

    it("asks first for a session another desktop holds, then takes it over and stops it", async () => {
      await renderDialog({ supported: true, sessions: [session("b", "other", "deploy")] });
      await click(q("running-session-stop-b"));
      expect(q("confirm-stop-session-dialog")).toBeNull();
      expect(q("running-session-stop-other-dialog")?.textContent).toContain(
        "Another termiHub is using “deploy”. Stopping it ends it there too."
      );
      await click(q("running-session-stop-other-confirm"));
      expect(mockedTakeOver).toHaveBeenCalledWith("agent-1", "b");
      expect(mockedClose).toHaveBeenCalledWith("agent-1", "b");
    });

    it("takes nothing over when the other-desktop confirm is cancelled (#3395)", async () => {
      await renderDialog({ supported: true, sessions: [session("b", "other")] });
      await click(q("running-session-stop-b"));
      await click(q("running-session-stop-other-cancel"));
      expect(mockedTakeOver).not.toHaveBeenCalled();
      expect(mockedClose).not.toHaveBeenCalled();
      expect(q("running-session-b")).not.toBeNull();
    });

    it("keeps the row when the stop fails", async () => {
      mockedClose.mockRejectedValue(new Error("Session not found"));
      await renderDialog({ supported: true, sessions: [session("a", "none")] });
      await click(q("running-session-stop-a"));
      await click(q("confirm-stop-session-confirm"));
      expect(q("running-session-a")).not.toBeNull();
    });
  });

  describe("Stop all (#7124)", () => {
    beforeEach(() => {
      mockedClose.mockResolvedValue(undefined);
      mockedTakeOver.mockResolvedValue(undefined);
    });

    it("shows only when more than one session runs", async () => {
      await renderDialog({ supported: true, sessions: [session("a", "none")] });
      expect(q("running-sessions-stop-all")).toBeNull();
    });

    it("confirms with the count and stops every session", async () => {
      await renderDialog({
        supported: true,
        sessions: [session("a", "none"), session("b", "other"), session("c", "self")],
      });
      await click(q("running-sessions-stop-all"));
      const dialog = q("running-sessions-stop-all-dialog");
      expect(dialog?.textContent).toContain("Stop all sessions on “build-box”?");
      expect(dialog?.textContent).toContain("3 sessions running on “build-box” will end.");
      expect(dialog?.textContent).toContain(
        "1 of them is used by another termiHub and ends there too."
      );
      expect(mockedClose).not.toHaveBeenCalled();

      await click(q("running-sessions-stop-all-confirm-confirm"));
      expect(mockedClose).toHaveBeenCalledTimes(3);
      expect(mockedTakeOver).toHaveBeenCalledWith("agent-1", "b");
      expect(q("running-sessions-empty")).not.toBeNull();
    });

    it("keeps the rows that could not be stopped", async () => {
      mockedClose.mockImplementation((_a, id) =>
        id === "b" ? Promise.reject(new Error("busy")) : Promise.resolve()
      );
      await renderDialog({
        supported: true,
        sessions: [session("a", "none"), session("b", "none")],
      });
      await click(q("running-sessions-stop-all"));
      await click(q("running-sessions-stop-all-confirm-confirm"));
      expect(q("running-session-a")).toBeNull();
      expect(q("running-session-b")).not.toBeNull();
    });
  });
});
