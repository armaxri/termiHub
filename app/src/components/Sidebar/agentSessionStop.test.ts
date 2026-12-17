/** #7124: stopping a session from the agent's lists picks the right path. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import * as api from "@/services/api";
import { endListedAgentSession, stopAgentSession, stopAgentSessions } from "./agentSessionStop";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return { ...actual, closeAgentSession: vi.fn(), takeOverAgentSession: vi.fn() };
});
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendError: vi.fn() }));

const close = vi.mocked(api.closeAgentSession);
const takeOver = vi.mocked(api.takeOverAgentSession);

describe("stopAgentSession (#7124)", () => {
  let stopPersistent: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState(useAppStore.getInitialState());
    stopPersistent = vi.fn(() => Promise.resolve(null as Error | null));
    useAppStore.setState({
      stopPersistentSession: stopPersistent as never,
      persistentSessions: {
        "a1:def-bg": {
          connectionId: "a1:def-bg",
          sessionId: "s",
          state: "running",
          attachedTabIds: [],
        },
        "a1:def-old": {
          connectionId: "a1:def-old",
          sessionId: null,
          state: "stopped",
          attachedTabIds: [],
        },
      },
    });
    close.mockResolvedValue(undefined);
    takeOver.mockResolvedValue(undefined);
  });

  it("stops a tracked background session through its run state", async () => {
    await stopAgentSession("a1", { sessionId: "x", definitionId: "def-bg" });
    expect(stopPersistent).toHaveBeenCalledWith("a1:def-bg");
    expect(close).not.toHaveBeenCalled();
  });

  it("rejects when the background-session stop could not reach the agent (#7407)", async () => {
    stopPersistent.mockResolvedValueOnce(new Error("still running on agent a1"));
    await expect(
      stopAgentSession("a1", { sessionId: "x", definitionId: "def-bg" })
    ).rejects.toThrow("still running on agent a1");
    expect(close).not.toHaveBeenCalled();
  });

  it("closes an ad-hoc or orphaned session on the agent", async () => {
    await stopAgentSession("a1", { sessionId: "x", definitionId: null });
    await stopAgentSession("a1", { sessionId: "y", definitionId: "def-old", holder: "none" });
    expect(close).toHaveBeenCalledWith("a1", "x");
    expect(close).toHaveBeenCalledWith("a1", "y");
    expect(takeOver).not.toHaveBeenCalled();
  });

  it("never takes over a session another desktop holds by itself (#3395)", async () => {
    await stopAgentSession("a1", { sessionId: "z", definitionId: "def-bg", holder: "other" });
    expect(stopPersistent).not.toHaveBeenCalled();
    expect(takeOver).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith("a1", "z");
  });

  it("stopAgentSessions stops each session with the given stop", async () => {
    const stop = vi.fn(() => Promise.resolve());
    const failed = await stopAgentSessions("a1", [{ sessionId: "p" }, { sessionId: "q" }], stop);
    expect(failed).toEqual([]);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(close).not.toHaveBeenCalled();
  });

  it("rejects when the agent refuses", async () => {
    close.mockRejectedValue(new Error("Session not found"));
    await expect(stopAgentSession("a1", { sessionId: "x" })).rejects.toThrow("Session not found");
  });

  it("stopAgentSessions returns the sessions that could not be stopped", async () => {
    close.mockImplementation((_a, id) =>
      id === "bad" ? Promise.reject(new Error("no")) : Promise.resolve()
    );
    const failed = await stopAgentSessions("a1", [{ sessionId: "ok" }, { sessionId: "bad" }]);
    expect(failed).toEqual([{ sessionId: "bad" }]);
  });

  it("endListedAgentSession takes over a session another termiHub holds, then ends it (#7883)", async () => {
    await endListedAgentSession("a1", { sessionId: "z", definitionId: null, holder: "other" });
    expect(takeOver).toHaveBeenCalledWith("a1", "z");
    expect(close).toHaveBeenCalledWith("a1", "z");
    expect(takeOver.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
  });

  it("endListedAgentSession ends an unattached session without a takeover", async () => {
    await endListedAgentSession("a1", { sessionId: "u", definitionId: null, holder: "none" });
    expect(takeOver).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith("a1", "u");
  });
});
