import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { AgentPendingUpdate } from "@/store/appStore";
import type { RemoteAgentDefinition } from "@/types/connection";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import * as api from "@/services/api";
import {
  AgentUpdateBanner,
  applyLabel,
  useAgentUpdateMarker,
  waitingForDetail,
  waitingNote,
} from "./AgentUpdateBanner";
import type { AgentHostSessionInfo } from "@/services/api";
import { readFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";
import * as expectedApplyDisconnect from "./expectedApplyDisconnect";
import { AGENT_UPDATE_MEANING_LOOK, agentUpdateOutcomeMeaning } from "./agentUpdateError";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

// The expected-vs-real disconnect classification is unit-tested in
// expectedApplyDisconnect.test.ts (structured error code first, then the agents
// region's connectionState over a timed window). Here it is mocked to a boolean
// so most component tests assert the *wiring*: a true verdict → instructional
// success; a false verdict → the real failure is surfaced (rethrown), never
// swallowed. The #2840 cases below opt back into the real classifier.
vi.mock("./expectedApplyDisconnect", () => ({
  isExpectedApplyDisconnect: vi.fn(),
}));

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    requestAgentDeferredUpdate: vi.fn(),
    requestAgentUpdate: vi.fn(),
    cancelAgentDeferredUpdate: vi.fn(),
    listAgentHostSessions: vi.fn(),
    takeOverAgentSession: vi.fn(),
    closeAgentSession: vi.fn(),
  };
});

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  progress: vi.fn(),
  failure: vi.fn(),
}));

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: toastMocks,
  };
});

const mockedApi = vi.mocked(api);
const mockedDisconnect = vi.mocked(expectedApplyDisconnect);

const AGENT_ID = "agent-1";
const AGENT_NAME = "prod-box";

function stagedUpdate(overrides: Partial<AgentPendingUpdate> = {}): AgentPendingUpdate {
  return { currentVersion: "0.1.0", availableVersion: "0.2.0", staged: true, ...overrides };
}

let container: HTMLDivElement;
let root: Root;

/** `n` session labels as the sidebar numbers them: bash, bash 2, … */
function names(n: number): string[] {
  return Array.from({ length: n }, (_, i) => (i === 0 ? "bash" : `bash ${i + 1}`));
}

async function render(openSessions?: number) {
  await act(async () => {
    root.render(
      <AgentUpdateBanner
        agentId={AGENT_ID}
        agentName={AGENT_NAME}
        sessionNames={openSessions === undefined ? undefined : names(openSessions)}
      />
    );
  });
}

/**
 * What the agent row's mark says about the update (#8251: the header's one
 * mark carries these words), as a probe with the old marker's test hooks.
 */
function AgentUpdateMarker({ agentId }: { agentId: string }) {
  const marker = useAgentUpdateMarker(agentId);
  if (!marker) return null;
  return (
    <span
      role="img"
      aria-label={marker.label}
      data-testid={`agent-update-marker-${agentId}`}
      data-state={marker.waiting ? "waiting" : undefined}
    />
  );
}

/** The banner inside a sidebar at its narrowest width, beside the row marker. */
async function renderInNarrowSidebar() {
  await act(async () => {
    root.render(
      <div style={{ width: 200 }} data-testid="narrow-sidebar">
        <div data-testid="agent-row">
          <span>{AGENT_NAME}</span>
          <AgentUpdateMarker agentId={AGENT_ID} />
        </div>
        <AgentUpdateBanner agentId={AGENT_ID} agentName={AGENT_NAME} sessionNames={names(2)} />
      </div>
    );
  });
}

/** The declarations of one CSS rule, `{}` when the selector is missing. */
function cssRule(selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(bannerCss);
  if (!match) return {};
  return Object.fromEntries(
    match[2]
      .split(";")
      .map((d) => d.split(":").map((part) => part.trim()))
      .filter(([k, v]) => k && v)
      .map(([k, v]) => [k, v])
  );
}

function byTestId(id: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${id}"]`);
}

const bannerCss = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "AgentUpdateBanner.css"),
  "utf8"
);

const bannerId = `agent-update-banner-${AGENT_ID}`;
const applyId = `agent-update-banner-apply-${AGENT_ID}`;
const dismissId = `agent-update-banner-dismiss-${AGENT_ID}`;

setupAgentsRegion();

describe("AgentUpdateBanner", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({
      agentUpdates: { [AGENT_ID]: stagedUpdate() },
      agentUpdatesDismissed: {},
    });
    mockedApi.requestAgentDeferredUpdate.mockResolvedValue({ applied: true, activeSessions: 0 });
    mockedApi.listAgentHostSessions.mockResolvedValue({ supported: true, sessions: [] });
    mockedApi.takeOverAgentSession.mockResolvedValue(undefined);
    mockedApi.closeAgentSession.mockResolvedValue(undefined);
    // Default: no transport drop observed (real-failure verdict) unless a test opts in.
    mockedDisconnect.isExpectedApplyDisconnect.mockResolvedValue(false);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("renders when a staged update exists", async () => {
    await render();
    expect(byTestId(bannerId)).not.toBeNull();
    expect(byTestId(`agent-update-banner-title-${AGENT_ID}`)?.textContent).toBe(
      "Update to v0.2.0 available"
    );
    // The strip is a region named after its agent, not prose about it.
    expect(byTestId(bannerId)?.getAttribute("aria-label")).toBe(`Update for “${AGENT_NAME}”`);
  });

  it("labels the apply button with what it does", async () => {
    await render();
    expect(byTestId(applyId)?.textContent).toBe("Restart agent and update");
    // #5980: "Close" beside "Waits for 1 session … to close." read as
    // closing the session; the strip is put off for later instead.
    expect(byTestId(dismissId)?.textContent).toBe("Later");
  });

  describe("button says what it does (#7039)", () => {
    const noteId = `agent-update-banner-note-${AGENT_ID}`;
    const sessionsId = `agent-update-banner-sessions-${AGENT_ID}`;

    it("offers an immediate restart only when no session is open", async () => {
      await render(0);
      expect(byTestId(applyId)?.textContent).toBe("Restart agent and update");
      expect(applyLabel(0)).toBe("Restart agent and update");
    });

    it("says the update waits while sessions are open", async () => {
      await render(1);
      expect(byTestId(applyId)?.textContent).toBe("Update when sessions close");
      await render(3);
      expect(byTestId(applyId)?.textContent).toBe("Update when sessions close");
      expect(applyLabel(3)).toBe("Update when sessions close");
    });

    it("drops the 'keep running' line that contradicted a restart label", async () => {
      await render(2);
      expect(byTestId(`agent-update-banner-consequence-${AGENT_ID}`)).toBeNull();
      expect(byTestId(bannerId)?.textContent).not.toContain("keep running");
    });

    it("counts the open sessions in the note, without their names", async () => {
      const long = "sys-pr-agent-polish-ce15a8fc · bash";
      await act(async () => {
        root.render(
          <AgentUpdateBanner
            agentId={AGENT_ID}
            agentName={AGENT_NAME}
            sessionNames={[long, "b", "c"]}
          />
        );
      });
      expect(byTestId(noteId)?.textContent).toBe("Waits for 3 open sessions to close.");
      expect(byTestId(noteId)?.textContent).not.toContain(long);
      expect(waitingNote(1)).toBe("Waits for 1 open session to close.");
    });

    it("lists the names in a collapsed list under the buttons", async () => {
      const long = "sys-pr-agent-polish-ce15a8fc · bash";
      await act(async () => {
        root.render(
          <AgentUpdateBanner
            agentId={AGENT_ID}
            agentName={AGENT_NAME}
            sessionNames={[long, "bash 2"]}
          />
        );
      });
      const list = byTestId(sessionsId) as HTMLDetailsElement | null;
      expect(list?.tagName).toBe("DETAILS");
      expect(list?.open).toBe(false);
      expect(byTestId(`agent-update-banner-sessions-toggle-${AGENT_ID}`)?.textContent).toBe(
        "Show 2 sessions"
      );
      // Opening the list never moves the buttons: it comes after them.
      const actions = byTestId(applyId)?.parentElement;
      expect(actions?.nextElementSibling).toBe(list);
      const first = byTestId(`agent-update-banner-session-${AGENT_ID}-0`);
      expect(first?.textContent).toBe(long);
      // A cut name shows in the shared tooltip, never a native title (#9896).
      expect(first?.querySelector("[title]")).toBeNull();
      expect(first?.hasAttribute("title")).toBe(false);
      expect(byTestId(`agent-update-banner-session-${AGENT_ID}-1`)?.textContent).toBe("bash 2");
      // Each name stays on one line (#5980), cut with an ellipsis.
      const rule = cssRule(".agent-update-banner__session");
      expect(rule["white-space"]).toBe("nowrap");
      expect(rule.overflow).toBe("hidden");
      expect(rule["text-overflow"]).toBe("ellipsis");
    });

    it("shows no session list when no session is open", async () => {
      await render(0);
      expect(byTestId(sessionsId)).toBeNull();
    });
  });

  describe("narrow sidebar (#5821)", () => {
    it("puts only a marker on the row and the words in the strip", async () => {
      await renderInNarrowSidebar();
      const row = byTestId("agent-row");
      const marker = byTestId(`agent-update-marker-${AGENT_ID}`);
      expect(marker).not.toBeNull();
      expect(row?.contains(marker)).toBe(true);
      // No prose on the row: just the agent's name; the marker speaks via its label.
      expect(row?.textContent).toBe(AGENT_NAME);
      expect(marker?.getAttribute("aria-label")).toBe("Update to v0.2.0 available");
      // The strip is a sibling of the row, not inside it.
      const strip = byTestId(bannerId);
      expect(row?.contains(strip)).toBe(false);
      expect(strip?.parentElement).toBe(byTestId("narrow-sidebar"));
    });

    it("stacks the strip full width so its text never shares a line with the buttons", () => {
      const strip = cssRule(".agent-update-banner");
      expect(strip["flex-direction"]).toBe("column");
      expect(strip.width).toBe("100%");
      // The actions keep one row of their own, or stack when narrow (#7524,
      // AgentUpdateBanner.layout.test.ts), rather than squeezing the text.
      expect(cssRule(".agent-update-banner__actions")["flex-wrap"]).toBe("nowrap");
      expect(cssRule(".agent-update-banner__title")["overflow-wrap"]).toBe("break-word");
      expect(cssRule(".agent-update-banner__title")["min-width"]).toBe("0");
    });

    it("keeps the strip's text short", async () => {
      await renderInNarrowSidebar();
      const title = byTestId(`agent-update-banner-title-${AGENT_ID}`)?.textContent ?? "";
      const note = byTestId(`agent-update-banner-note-${AGENT_ID}`)?.textContent ?? "";
      expect(title.split(" ").length).toBeLessThanOrEqual(4);
      expect(note).toBe("Waits for 2 open sessions to close.");
    });

    it("shows neither marker nor strip once closed", async () => {
      await renderInNarrowSidebar();
      await act(async () => {
        byTestId(dismissId)?.click();
      });
      expect(byTestId(`agent-update-marker-${AGENT_ID}`)).toBeNull();
      expect(byTestId(bannerId)).toBeNull();
    });
  });

  describe("confirm before apply (#5821)", () => {
    const confirmId = `agent-update-confirm-${AGENT_ID}`;

    it("applies at once, without asking, when no session is open", async () => {
      await render(0);
      expect(byTestId(`agent-update-banner-note-${AGENT_ID}`)?.textContent).toBe(
        "The agent restarts and reconnects."
      );
      await act(async () => {
        byTestId(applyId)?.click();
      });
      expect(byTestId(confirmId)).toBeNull();
      expect(mockedApi.requestAgentDeferredUpdate).toHaveBeenCalledWith(AGENT_ID);
    });

    it("asks first and names the open sessions", async () => {
      await render(2);
      await act(async () => {
        byTestId(applyId)?.click();
      });
      expect(mockedApi.requestAgentDeferredUpdate).not.toHaveBeenCalled();
      const dialog = byTestId(confirmId);
      expect(dialog).not.toBeNull();
      expect(dialog?.textContent).toContain(`Update “${AGENT_NAME}”?`);
      expect(dialog?.textContent).toContain("2 sessions (bash, bash 2) are open on this agent");
      expect(dialog?.textContent).toContain("not interrupted");
      await act(async () => {
        byTestId(`${confirmId}-confirm`)?.click();
      });
      expect(mockedApi.requestAgentDeferredUpdate).toHaveBeenCalledWith(AGENT_ID);
    });

    it("uses the singular for one session", async () => {
      await render(1);
      await act(async () => {
        byTestId(applyId)?.click();
      });
      expect(byTestId(confirmId)?.textContent).toContain("1 session (bash) is open on this agent");
    });

    it("does nothing when the confirm is canceled", async () => {
      await render(3);
      await act(async () => {
        byTestId(applyId)?.click();
      });
      await act(async () => {
        byTestId(`${confirmId}-cancel`)?.click();
      });
      expect(mockedApi.requestAgentDeferredUpdate).not.toHaveBeenCalled();
      expect(byTestId(confirmId)).toBeNull();
      expect(byTestId(bannerId)).not.toBeNull();
    });
  });

  it("does not render when no update is recorded", async () => {
    useAppStore.setState({ agentUpdates: {} });
    await render();
    expect(byTestId(bannerId)).toBeNull();
  });

  it("does not render when the update is not staged", async () => {
    useAppStore.setState({ agentUpdates: { [AGENT_ID]: stagedUpdate({ staged: false }) } });
    await render();
    expect(byTestId(bannerId)).toBeNull();
  });

  it("applies immediately and shows progress that resolves later (#7126)", async () => {
    await render();
    await act(async () => {
      byTestId(applyId)?.click();
    });
    expect(mockedApi.requestAgentDeferredUpdate).toHaveBeenCalledWith(AGENT_ID);
    // No success claimed for something still in progress.
    expect(toastMocks.success).not.toHaveBeenCalled();
    expect(toastMocks.progress).toHaveBeenCalledTimes(1);
    // The shared progress toast (#9497), with Hide while the agent restarts.
    expect(toastMocks.progress.mock.calls[0][0].title).toBe(`Updating the agent on ${AGENT_NAME}…`);
    expect(toastMocks.progress.mock.calls[0][0].id).toBe(`agent-update-progress-${AGENT_ID}`);
    expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]).toEqual({
      version: "0.2.0",
      fromVersion: "0.1.0",
      activeSessions: 0,
      phase: "applying",
    });
    // The strip and marker step aside while the agent restarts.
    expect(byTestId(bannerId)).toBeNull();
  });

  it("keeps a waiting update visible with Cancel when applied=false (#7126)", async () => {
    mockedApi.requestAgentDeferredUpdate.mockResolvedValue({ applied: false, activeSessions: 3 });
    await render(3);
    await act(async () => {
      byTestId(applyId)?.click();
    });
    await act(async () => {
      byTestId(`agent-update-confirm-${AGENT_ID}-confirm`)?.click();
    });
    // No vanishing toast: the strip turns into the waiting note in place.
    expect(toastMocks.info).not.toHaveBeenCalled();
    expect(toastMocks.success).not.toHaveBeenCalled();
    expect(byTestId(bannerId)?.getAttribute("data-state")).toBe("waiting");
    expect(byTestId(`agent-update-banner-note-${AGENT_ID}`)?.textContent).toBe(
      "Updates to v0.2.0 when the last session closes."
    );
    expect(byTestId(`agent-update-banner-cancel-${AGENT_ID}`)?.textContent).toBe("Cancel");
    expect(useAppStore.getState().agentUpdatesDismissed[AGENT_ID]).not.toBe(true);
  });

  it("treats a post-apply transport drop (flow-state verdict) as progress, not an error", async () => {
    // The apply RPC rejects because the transport died as the agent re-execs; the
    // classifier confirms the agent's connection dropped → expected. The
    // rejection message is deliberately non-English to prove the decision does not
    // depend on message text.
    const dropped = new Error("Verbindung getrennt");
    mockedApi.requestAgentDeferredUpdate.mockRejectedValue(dropped);
    mockedDisconnect.isExpectedApplyDisconnect.mockResolvedValue(true);
    await render();
    await act(async () => {
      byTestId(applyId)?.click();
    });
    expect(mockedDisconnect.isExpectedApplyDisconnect).toHaveBeenCalledWith(AGENT_ID, dropped);
    expect(toastMocks.progress).toHaveBeenCalledTimes(1);
    expect(toastMocks.failure).not.toHaveBeenCalled();
    expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]?.phase).toBe("applying");
  });

  it("does NOT swallow a real update failure as success when the connection stays up", async () => {
    // The apply RPC rejects with a message that mentions "connection"/"closed" — the
    // old substring classifier would have misreported this as success. The connection
    // did not drop (verdict false), so it must be surfaced as a real failure: no
    // instructional toast, the staged update is not dismissed, the banner stays.
    const failure = new Error("update failed: connection to release server closed");
    mockedApi.requestAgentDeferredUpdate.mockRejectedValue(failure);
    mockedDisconnect.isExpectedApplyDisconnect.mockResolvedValue(false);
    await render();
    await act(async () => {
      byTestId(applyId)?.click();
    });
    expect(mockedDisconnect.isExpectedApplyDisconnect).toHaveBeenCalledWith(AGENT_ID, failure);
    expect(toastMocks.info).not.toHaveBeenCalled();
    expect(useAppStore.getState().agentUpdatesDismissed[AGENT_ID]).not.toBe(true);
    expect(byTestId(bannerId)).not.toBeNull();
  });

  describe("structured apply-error envelope (#2840, real classifier)", () => {
    beforeEach(async () => {
      const actual = await vi.importActual<typeof import("./expectedApplyDisconnect")>(
        "./expectedApplyDisconnect"
      );
      // Real classifier, with a short fallback window so the test stays fast.
      mockedDisconnect.isExpectedApplyDisconnect.mockImplementation((id, err) =>
        actual.isExpectedApplyDisconnect(id, err, 20)
      );
      // The agent's connection stays up throughout: only the structured code can
      // make the apply failure count as the expected swap disconnect.
      seedAgentsRegion({
        remoteAgents: [
          { id: AGENT_ID, name: AGENT_NAME, connectionState: "connected", config: {} },
        ] as unknown as RemoteAgentDefinition[],
      });
    });

    it("treats a structured transport-close as the expected swap disconnect", async () => {
      mockedApi.requestAgentDeferredUpdate.mockRejectedValue({
        code: "agent_transport_closed",
        message: "Remote agent error: Verbindung getrennt",
        details: null,
      });
      await render();
      await act(async () => {
        byTestId(applyId)?.click();
      });
      expect(toastMocks.progress).toHaveBeenCalledTimes(1);
      expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]?.phase).toBe("applying");
    });

    it("surfaces a structured agent-reported application error as a real failure", async () => {
      mockedApi.requestAgentDeferredUpdate.mockRejectedValue({
        code: "remote_error",
        message: "Remote agent error: update refused, connection closed by policy",
        details: null,
      });
      await render();
      await act(async () => {
        byTestId(applyId)?.click();
        // Let the (shortened) connection-state fallback window elapse.
        await vi.advanceTimersByTimeAsync(60);
      });
      expect(toastMocks.info).not.toHaveBeenCalled();
      expect(useAppStore.getState().agentUpdatesDismissed[AGENT_ID]).not.toBe(true);
      expect(byTestId(bannerId)).not.toBeNull();
    });
  });

  it("hides the banner on Dismiss without calling the update API", async () => {
    await render();
    await act(async () => {
      byTestId(dismissId)?.click();
    });
    expect(byTestId(bannerId)).toBeNull();
    expect(mockedApi.requestAgentDeferredUpdate).not.toHaveBeenCalled();
    expect(useAppStore.getState().agentUpdatesDismissed[AGENT_ID]).toBe(true);
  });

  describe("coordinated strategy (#1602)", () => {
    function seedCoordinatedAgent(): void {
      seedAgentsRegion({
        remoteAgents: [
          {
            id: AGENT_ID,
            name: AGENT_NAME,
            config: { updateStrategy: "coordinated" },
          },
        ] as unknown as RemoteAgentDefinition[],
      });
    }

    it("routes Apply Now through agent.request_update, not the deferred RPC", async () => {
      seedCoordinatedAgent();
      mockedApi.requestAgentUpdate.mockResolvedValue({
        applied: true,
        activeSessions: 0,
        notifiedClients: 2,
        allAcked: true,
        remainingClients: [],
      });
      await render();
      await act(async () => {
        byTestId(applyId)?.click();
      });
      expect(mockedApi.requestAgentUpdate).toHaveBeenCalledWith(AGENT_ID);
      expect(mockedApi.requestAgentDeferredUpdate).not.toHaveBeenCalled();
      // The progress notice mentions the hosts that were warned.
      expect(toastMocks.progress).toHaveBeenCalledTimes(1);
      expect(toastMocks.progress.mock.calls[0][0].description).toContain(
        "2 other termiHubs were told"
      );
    });

    it("shows the deferred message when the coordinated apply is deferred", async () => {
      seedCoordinatedAgent();
      mockedApi.requestAgentUpdate.mockResolvedValue({
        applied: false,
        activeSessions: 4,
        notifiedClients: 1,
        allAcked: true,
        remainingClients: [],
      });
      await render();
      await act(async () => {
        byTestId(applyId)?.click();
      });
      expect(toastMocks.info).not.toHaveBeenCalled();
      expect(toastMocks.success).not.toHaveBeenCalled();
      expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]).toMatchObject({
        phase: "waiting",
        activeSessions: 4,
      });
    });
  });

  describe("refused update (#7882)", () => {
    const setupId = `agent-update-banner-setup-${AGENT_ID}`;

    async function refuse(code: string, message = "refused"): Promise<void> {
      mockedApi.requestAgentDeferredUpdate.mockRejectedValue({ code, message, details: null });
      await act(async () => {
        byTestId(applyId)?.click();
      });
    }

    async function renderWithSetup(onSetupAgent = vi.fn()) {
      await act(async () => {
        root.render(
          <AgentUpdateBanner
            agentId={AGENT_ID}
            agentName={AGENT_NAME}
            onSetupAgent={onSetupAgent}
          />
        );
      });
      return onSetupAgent;
    }

    it("drops the update offer for a refused signature and offers setup", async () => {
      const onSetupAgent = await renderWithSetup();
      await refuse("update_signature_rejected");
      expect(byTestId(bannerId)?.getAttribute("data-state")).toBe("refused");
      expect(byTestId(`agent-update-banner-title-${AGENT_ID}`)?.textContent).toBe(
        "v0.2.0 was refused: signature check failed"
      );
      expect(byTestId(applyId)).toBeNull();
      expect(byTestId(bannerId)?.textContent).not.toContain("Restart agent and update");
      await act(async () => {
        byTestId(setupId)?.click();
      });
      expect(onSetupAgent).toHaveBeenCalledTimes(1);
    });

    it("tells a missing permission to set the agent up again, not reconnect", async () => {
      await renderWithSetup();
      await refuse("update_unauthorized");
      expect(byTestId(`agent-update-banner-note-${AGENT_ID}`)?.textContent).toBe(
        "Set the agent up again from this termiHub."
      );
      expect(byTestId(setupId)).not.toBeNull();
      expect(byTestId(bannerId)?.textContent).not.toMatch(/reconnect/i);
    });

    it("offers only Dismiss for a refused downgrade", async () => {
      useAppStore.setState({
        agentUpdates: {
          [AGENT_ID]: stagedUpdate({ currentVersion: "0.7.0", availableVersion: "0.6.0" }),
        },
      });
      await renderWithSetup();
      await refuse("update_downgrade_refused");
      expect(byTestId(`agent-update-banner-note-${AGENT_ID}`)?.textContent).toBe(
        "The agent runs v0.7.0, newer than v0.6.0. Nothing to do."
      );
      expect(byTestId(setupId)).toBeNull();
      expect(byTestId(applyId)).toBeNull();
      await act(async () => {
        byTestId(dismissId)?.click();
      });
      expect(byTestId(bannerId)).toBeNull();
    });

    // One event, one meaning (#8244): the strip draws the glyph and tone of
    // the toast raised for the same refusal.
    const agreeing = [
      ["update_signature_rejected", "signature", "failure", "lucide-octagon-x"],
      ["update_unauthorized", "unauthorized", "failure", "lucide-octagon-x"],
      ["permission_denied", "noWriteAccess", "failure", "lucide-octagon-x"],
      ["update_downgrade_refused", "downgrade", "info", "lucide-info"],
    ] as const;

    it.each(agreeing)(
      "draws a %s refusal in the strip with the toast's meaning",
      async (code, kind, meaning, glyph) => {
        await renderWithSetup();
        await refuse(code);
        const strip = byTestId(bannerId);
        expect(strip?.getAttribute("data-kind")).toBe(kind);
        expect(strip?.getAttribute("data-meaning")).toBe(meaning);
        const icon = byTestId(`agent-update-banner-icon-${AGENT_ID}`);
        expect(icon?.classList.contains(glyph)).toBe(true);
        expect(icon?.classList.contains("lucide-triangle-alert")).toBe(false);
        expect(icon?.classList.contains(AGENT_UPDATE_MEANING_LOOK[meaning].toneClass)).toBe(true);
        // The toast for the same event: a failure toast, or a neutral notice.
        const toasted = meaning === "failure" ? toastMocks.failure : toastMocks.info;
        const other = meaning === "failure" ? toastMocks.info : toastMocks.failure;
        expect(toasted).toHaveBeenCalledTimes(1);
        expect(other).not.toHaveBeenCalled();
      }
    );

    it("draws a rolled-back version as a failure, like its toast", async () => {
      useAppStore.getState().setAgentUpdateRefused(AGENT_ID, {
        version: "0.2.0",
        kind: "rolledBack",
      });
      await renderWithSetup();
      expect(byTestId(bannerId)?.getAttribute("data-meaning")).toBe(
        agentUpdateOutcomeMeaning("rolledBack")
      );
      expect(
        byTestId(`agent-update-banner-icon-${AGENT_ID}`)?.classList.contains("lucide-octagon-x")
      ).toBe(true);
    });

    it("tells a refused downgrade in a neutral notice, not a failure", async () => {
      await renderWithSetup();
      await refuse("update_downgrade_refused");
      expect(toastMocks.failure).not.toHaveBeenCalled();
      const [title, opts] = toastMocks.info.mock.calls[0];
      expect(title).toBe(`No update needed on ${AGENT_NAME}`);
      expect(opts.testId).toBe(`agent-update-error-${AGENT_ID}-downgrade`);
      expect(opts.description).toMatch(/Nothing to do\.$/);
    });

    it("keeps the update offer after a full disk, without a Retry", async () => {
      await renderWithSetup();
      await refuse("remote_error", "Failed to apply update: No space left on device");
      const raised = toastMocks.failure.mock.calls[0][0];
      expect(raised.testId).toBe(`agent-update-error-${AGENT_ID}-diskFull`);
      expect(raised.retry).toBeUndefined();
      expect(raised.reason).not.toMatch(/Try again/);
      // Freeing space and updating again can work: the offer stays.
      expect(byTestId(bannerId)?.getAttribute("data-state")).toBeNull();
      expect(byTestId(applyId)).not.toBeNull();
    });

    // A refusal is never shown as a success (#8258): the apply click's flash
    // must not carry over to the refused strip's buttons, at any point.
    it.each([
      "update_signature_rejected",
      "update_unauthorized",
      "permission_denied",
      "update_downgrade_refused",
    ])("never flashes success on the refused strip after %s", async (code) => {
      await renderWithSetup();
      await refuse(code);
      const flashing = () =>
        [setupId, dismissId].filter((id) => byTestId(id)?.classList.contains("ui-btn--success"));
      expect(byTestId(bannerId)?.getAttribute("data-state")).toBe("refused");
      expect(flashing()).toEqual([]);
      for (let i = 0; i < 6; i++) {
        await act(async () => {
          vi.advanceTimersByTime(500);
        });
        expect(flashing()).toEqual([]);
      }
    });

    it("does not flash success on the apply button when the apply failed", async () => {
      await renderWithSetup();
      await refuse("remote_error", "Failed to apply update: No space left on device");
      const apply = byTestId(applyId);
      expect(apply).not.toBeNull();
      expect(apply?.classList.contains("ui-btn--success")).toBe(false);
      // The failure has its own toast; the Button raises no generic one.
      expect(toastMocks.failure).toHaveBeenCalledTimes(1);
    });

    it("tells the same next step in the toast and the strip for a refused signature", async () => {
      await renderWithSetup();
      await refuse("update_signature_rejected");
      const note = byTestId(`agent-update-banner-note-${AGENT_ID}`)?.textContent ?? "";
      expect(note).toMatch(/^Set the agent up again/);
      const raised = toastMocks.failure.mock.calls[0][0];
      expect((raised.reason as string).endsWith(note)).toBe(true);
      expect(raised.reason).not.toMatch(/Don't retry/);
      expect(byTestId(setupId)?.textContent).toBe("Set up agent…");
    });

    it("hides the row's update marker while the version is refused", async () => {
      await act(async () => {
        root.render(
          <>
            <AgentUpdateMarker agentId={AGENT_ID} />
            <AgentUpdateBanner agentId={AGENT_ID} agentName={AGENT_NAME} />
          </>
        );
      });
      expect(byTestId(`agent-update-marker-${AGENT_ID}`)).not.toBeNull();
      await refuse("update_signature_rejected");
      expect(byTestId(`agent-update-marker-${AGENT_ID}`)).toBeNull();
    });

    it("offers the update again once a new version is reported", async () => {
      await renderWithSetup();
      await refuse("update_signature_rejected");
      // The same version again keeps it refused.
      await act(async () => {
        useAppStore.getState().setAgentUpdateAvailable(AGENT_ID, stagedUpdate());
      });
      expect(byTestId(bannerId)?.getAttribute("data-state")).toBe("refused");
      await act(async () => {
        useAppStore
          .getState()
          .setAgentUpdateAvailable(AGENT_ID, stagedUpdate({ availableVersion: "0.3.0" }));
      });
      expect(byTestId(bannerId)?.getAttribute("data-state")).toBeNull();
      expect(byTestId(applyId)).not.toBeNull();
      expect(useAppStore.getState().agentUpdatesRefused[AGENT_ID]).toBeUndefined();
    });
  });

  describe("failures and the waiting update (#7126)", () => {
    const failures = [
      [
        "update_signature_rejected",
        "signature",
        `Couldn't verify the update for “${AGENT_NAME}”`,
        false,
      ],
      [
        "update_unauthorized",
        "unauthorized",
        `Couldn't update the agent on “${AGENT_NAME}”`,
        false,
      ],
      ["remote_error", "failed", `Couldn't update the agent on “${AGENT_NAME}”`, true],
    ] as const;

    it.each(failures)(
      "names a %s refusal in its own toast, never the generic one",
      async (code, kind, title, retry) => {
        mockedApi.requestAgentDeferredUpdate.mockRejectedValue({
          code,
          message: "Remote agent error: Update signature rejected: bad signature",
          details: null,
        });
        await render();
        await act(async () => {
          byTestId(applyId)?.click();
        });
        expect(toastMocks.failure).toHaveBeenCalledTimes(1);
        const raised = toastMocks.failure.mock.calls[0][0];
        expect(raised.title).toBe(title);
        expect(raised.title).not.toBe("Couldn't complete that action");
        expect(raised.testId).toBe(`agent-update-error-${AGENT_ID}-${kind}`);
        expect(raised.retry !== undefined).toBe(retry);
        if (kind !== "failed") expect(raised.reason).not.toContain("Remote agent error");
        // The strip stays: the offer for a retryable failure, the refused
        // state for a refusal (#7882).
        expect(byTestId(bannerId)).not.toBeNull();
        expect(byTestId(bannerId)?.getAttribute("data-state")).toBe(retry ? null : "refused");
        expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]).toBeUndefined();
      }
    );

    function seedWaiting(activeSessions = 3): void {
      useAppStore.setState({
        agentUpdatesWaiting: {
          [AGENT_ID]: { version: "0.2.0", fromVersion: "0.1.0", activeSessions, phase: "waiting" },
        },
      });
    }

    it("keeps the row marker on with the sessions it waits for", async () => {
      seedWaiting();
      await renderInNarrowSidebar();
      const marker = byTestId(`agent-update-marker-${AGENT_ID}`);
      expect(marker?.getAttribute("data-state")).toBe("waiting");
      // The strip counts the live sessions (2) and keeps the marker current.
      expect(marker?.getAttribute("aria-label")).toBe("Update waits for 2 sessions to close");
    });

    it("shows the waiting note even after the offer was put off", async () => {
      seedWaiting();
      useAppStore.setState({ agentUpdatesDismissed: { [AGENT_ID]: true } });
      await render(3);
      expect(byTestId(bannerId)?.getAttribute("data-state")).toBe("waiting");
    });

    it("cancels the wait and brings the offer back", async () => {
      seedWaiting();
      mockedApi.cancelAgentDeferredUpdate.mockResolvedValue(true);
      await render(3);
      await act(async () => {
        byTestId(`agent-update-banner-cancel-${AGENT_ID}`)?.click();
      });
      expect(mockedApi.cancelAgentDeferredUpdate).toHaveBeenCalledWith(AGENT_ID);
      expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]).toBeUndefined();
      expect(byTestId(applyId)?.textContent).toBe("Update when sessions close");
      expect(toastMocks.info).not.toHaveBeenCalled();
    });

    it("says so when the update already ran before the cancel", async () => {
      seedWaiting();
      mockedApi.cancelAgentDeferredUpdate.mockResolvedValue(false);
      await render(3);
      await act(async () => {
        byTestId(`agent-update-banner-cancel-${AGENT_ID}`)?.click();
      });
      expect(toastMocks.info).toHaveBeenCalledWith(`The update on ${AGENT_NAME} already ran.`);
    });

    it("keeps the wait and says why when the cancel fails", async () => {
      seedWaiting();
      mockedApi.cancelAgentDeferredUpdate.mockRejectedValue(new Error("Method not found"));
      await render(3);
      await act(async () => {
        byTestId(`agent-update-banner-cancel-${AGENT_ID}`)?.click();
      });
      expect(toastMocks.failure.mock.calls[0][0].title).toBe(
        `Couldn't cancel the update on “${AGENT_NAME}”`
      );
      expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]).toBeDefined();
    });

    it("uses no swap or disconnect jargon", async () => {
      seedWaiting();
      await render(3);
      expect(byTestId(bannerId)?.textContent).not.toMatch(/swap|disconnect/i);
    });
  });

  describe("stop sessions and update now (#7883)", () => {
    const stopNowId = `agent-update-banner-stop-now-${AGENT_ID}`;
    const stopConfirmId = `agent-update-stop-now-confirm-${AGENT_ID}`;
    const waitsForId = `agent-update-banner-waits-for-${AGENT_ID}`;

    function hostSession(
      sessionId: string,
      title: string,
      holder: AgentHostSessionInfo["holder"]
    ): AgentHostSessionInfo {
      return {
        sessionId,
        title,
        type: "shell",
        status: "running",
        createdAt: "2026-12-17T08:00:00Z",
        lastActivity: "2026-12-17T08:00:00Z",
        holder,
        definitionId: null,
      };
    }

    const HOST_SESSIONS = [
      hostSession("s1", "bash", "self"),
      hostSession("s2", "build job", "none"),
      hostSession("s3", "deploy", "other"),
    ];

    function seedWaiting(activeSessions = 3): void {
      useAppStore.setState({
        agentUpdatesWaiting: {
          [AGENT_ID]: { version: "0.2.0", fromVersion: "0.1.0", activeSessions, phase: "waiting" },
        },
      });
    }

    async function renderWith(openSessions: number, onShowRunningSessions?: () => void) {
      await act(async () => {
        root.render(
          <AgentUpdateBanner
            agentId={AGENT_ID}
            agentName={AGENT_NAME}
            sessionNames={names(openSessions)}
            onShowRunningSessions={onShowRunningSessions}
          />
        );
      });
    }

    async function click(id: string) {
      await act(async () => {
        byTestId(id)?.click();
      });
    }

    it("offers it beside the update while sessions are open", async () => {
      await renderWith(2);
      expect(byTestId(stopNowId)?.textContent).toBe("Stop sessions and update now…");
    });

    it("does not offer it when no session is open", async () => {
      await renderWith(0);
      expect(byTestId(stopNowId)).toBeNull();
    });

    it("asks first, counts and names every session that ends and who holds it", async () => {
      mockedApi.listAgentHostSessions.mockResolvedValue({
        supported: true,
        sessions: HOST_SESSIONS,
      });
      await renderWith(1);
      await click(stopNowId);
      expect(mockedApi.listAgentHostSessions).toHaveBeenCalledWith(AGENT_ID);
      expect(mockedApi.closeAgentSession).not.toHaveBeenCalled();
      const dialog = byTestId(stopConfirmId);
      expect(dialog?.textContent).toContain(`Stop 3 sessions and update “${AGENT_NAME}”?`);
      expect(dialog?.textContent).toContain("then the agent restarts into v0.2.0");
      const items = Array.from(
        document.querySelectorAll(`[data-testid="${stopConfirmId}-list"] li`)
      ).map((li) => li.textContent);
      expect(items).toEqual([
        "bash · Open in this termiHub",
        "build job · Unattached",
        "deploy · Open in another termiHub",
      ]);
      expect(dialog?.textContent).toContain(
        "1 of them is used by another termiHub and ends there too."
      );
      expect(byTestId(`${stopConfirmId}-confirm`)?.textContent).toBe("Stop sessions and update");
    });

    it("uses the singular for one session", async () => {
      mockedApi.listAgentHostSessions.mockResolvedValue({
        supported: true,
        sessions: [hostSession("s1", "bash", "self")],
      });
      await renderWith(1);
      await click(stopNowId);
      expect(byTestId(stopConfirmId)?.textContent).toContain(
        `Stop 1 session and update “${AGENT_NAME}”?`
      );
    });

    it("caps a long list with the count of the rest", async () => {
      mockedApi.listAgentHostSessions.mockResolvedValue({
        supported: true,
        sessions: Array.from({ length: 9 }, (_, i) => hostSession(`s${i}`, `job ${i}`, "none")),
      });
      await renderWith(2);
      await click(stopNowId);
      const items = Array.from(
        document.querySelectorAll(`[data-testid="${stopConfirmId}-list"] li`)
      ).map((li) => li.textContent);
      expect(items).toHaveLength(6);
      expect(items[5]).toBe("and 4 more");
    });

    it("ends the sessions, taking over another termiHub's first, then applies", async () => {
      mockedApi.listAgentHostSessions.mockResolvedValue({
        supported: true,
        sessions: HOST_SESSIONS,
      });
      await renderWith(1);
      await click(stopNowId);
      await click(`${stopConfirmId}-confirm`);
      expect(mockedApi.takeOverAgentSession).toHaveBeenCalledTimes(1);
      expect(mockedApi.takeOverAgentSession).toHaveBeenCalledWith(AGENT_ID, "s3");
      expect(mockedApi.closeAgentSession.mock.calls.map((c) => c[1]).sort()).toEqual([
        "s1",
        "s2",
        "s3",
      ]);
      const lastClose = Math.max(...mockedApi.closeAgentSession.mock.invocationCallOrder);
      expect(mockedApi.requestAgentDeferredUpdate.mock.invocationCallOrder[0]).toBeGreaterThan(
        lastClose
      );
      expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]?.phase).toBe("applying");
      expect(toastMocks.progress).toHaveBeenCalled();
      expect(byTestId(stopConfirmId)).toBeNull();
    });

    it("does nothing when the confirm is canceled", async () => {
      mockedApi.listAgentHostSessions.mockResolvedValue({
        supported: true,
        sessions: HOST_SESSIONS,
      });
      await renderWith(1);
      await click(stopNowId);
      await click(`${stopConfirmId}-cancel`);
      expect(byTestId(stopConfirmId)).toBeNull();
      expect(mockedApi.closeAgentSession).not.toHaveBeenCalled();
      expect(mockedApi.requestAgentDeferredUpdate).not.toHaveBeenCalled();
    });

    it("says which sessions it could not stop and keeps the update waiting", async () => {
      mockedApi.listAgentHostSessions.mockResolvedValue({
        supported: true,
        sessions: HOST_SESSIONS,
      });
      mockedApi.closeAgentSession.mockImplementation((_a, id) =>
        id === "s2" ? Promise.reject(new Error("refused")) : Promise.resolve()
      );
      mockedApi.requestAgentDeferredUpdate.mockResolvedValue({ applied: false, activeSessions: 1 });
      await renderWith(1);
      await click(stopNowId);
      await click(`${stopConfirmId}-confirm`);
      expect(toastMocks.failure.mock.calls[0][0].title).toBe(
        `Couldn't stop 1 session on “${AGENT_NAME}”`
      );
      expect(byTestId(bannerId)?.getAttribute("data-state")).toBe("waiting");
    });

    it("applies at once when nothing is running on the host after all", async () => {
      await renderWith(1);
      await click(stopNowId);
      expect(byTestId(stopConfirmId)).toBeNull();
      expect(mockedApi.requestAgentDeferredUpdate).toHaveBeenCalledWith(AGENT_ID);
    });

    it("says why when the sessions cannot be listed, and stops nothing", async () => {
      mockedApi.listAgentHostSessions.mockRejectedValue(new Error("agent unreachable"));
      await renderWith(1);
      await click(stopNowId);
      expect(byTestId(stopConfirmId)).toBeNull();
      expect(toastMocks.failure.mock.calls[0][0].title).toBe(
        `Couldn't list the sessions on “${AGENT_NAME}”`
      );
      expect(mockedApi.closeAgentSession).not.toHaveBeenCalled();
      expect(mockedApi.requestAgentDeferredUpdate).not.toHaveBeenCalled();
    });

    it("offers it in the waiting strip too, and lets the waiting update run", async () => {
      seedWaiting();
      mockedApi.listAgentHostSessions.mockResolvedValue({
        supported: true,
        sessions: HOST_SESSIONS,
      });
      await renderWith(1);
      expect(byTestId(stopNowId)?.textContent).toBe("Stop sessions and update now…");
      await click(stopNowId);
      await click(`${stopConfirmId}-confirm`);
      expect(mockedApi.closeAgentSession).toHaveBeenCalledTimes(3);
      // The update is already asked for: the last session ending runs it.
      expect(mockedApi.requestAgentDeferredUpdate).not.toHaveBeenCalled();
      expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]).toMatchObject({
        version: "0.2.0",
        phase: "applying",
      });
      expect(toastMocks.progress).toHaveBeenCalled();
    });

    it("keeps waiting when a session in the waiting strip could not be stopped", async () => {
      seedWaiting();
      mockedApi.listAgentHostSessions.mockResolvedValue({
        supported: true,
        sessions: HOST_SESSIONS,
      });
      mockedApi.closeAgentSession.mockRejectedValue(new Error("refused"));
      await renderWith(1);
      await click(stopNowId);
      await click(`${stopConfirmId}-confirm`);
      expect(useAppStore.getState().agentUpdatesWaiting[AGENT_ID]?.phase).toBe("waiting");
      expect(toastMocks.failure.mock.calls[0][0].title).toBe(
        `Couldn't stop 3 sessions on “${AGENT_NAME}”`
      );
    });

    it("says what the waiting update waits for", async () => {
      seedWaiting();
      mockedApi.listAgentHostSessions.mockResolvedValue({
        supported: true,
        sessions: HOST_SESSIONS.slice(1),
      });
      await renderWith(0);
      expect(byTestId(`agent-update-banner-note-${AGENT_ID}`)?.textContent).toBe(
        "Updates to v0.2.0 when the last session closes."
      );
      expect(byTestId(waitsForId)?.textContent).toBe(
        "Waits for 2 sessions (1 unattached, 1 in another termiHub)."
      );
    });

    it("links the count to Running sessions…", async () => {
      seedWaiting();
      mockedApi.listAgentHostSessions.mockResolvedValue({
        supported: true,
        sessions: HOST_SESSIONS,
      });
      const onShow = vi.fn();
      await renderWith(1, onShow);
      const link = byTestId(`agent-update-banner-waits-for-link-${AGENT_ID}`);
      expect(link?.textContent).toBe("3 sessions");
      await click(`agent-update-banner-waits-for-link-${AGENT_ID}`);
      expect(onShow).toHaveBeenCalledTimes(1);
    });

    it("falls back to the agent's count when it cannot list its sessions", async () => {
      seedWaiting(4);
      mockedApi.listAgentHostSessions.mockResolvedValue({ supported: false, sessions: [] });
      await renderWith(0);
      expect(byTestId(waitsForId)?.textContent).toBe("Waits for 4 sessions.");
    });

    it("waitingForDetail names only the sessions this termiHub does not show", () => {
      expect(waitingForDetail([{ holder: "self" }, { holder: "self" }])).toBe("");
      expect(waitingForDetail([{ holder: "none" }, { holder: "none" }])).toBe("2 unattached");
      expect(waitingForDetail([{ holder: "self" }, { holder: "other" }, { holder: "other" }])).toBe(
        "1 open here, 2 in another termiHub"
      );
    });
  });
});
