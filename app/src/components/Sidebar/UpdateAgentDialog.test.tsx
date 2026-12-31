import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { UpdateAgentDialog } from "./UpdateAgentDialog";
import type { ConnectedHost } from "@/services/api";
import type { RemoteAgentConfig } from "@/types/terminal";
import * as api from "@/services/api";
import { toast } from "@/components/ui/Toast";
import { inlineStatusLive, recordToastCalls } from "@/test/inlineStatusProbe";
import { useAppStore } from "@/store/appStore";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    ...actual,
    updateAgent: vi.fn(),
    updateAgentForce: vi.fn(),
  };
});

vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
  (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
);

vi.mock("@/components/ui/Toast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/Toast")>();
  const { failureTo } = await import("@/test/toastFailure");
  const error = vi.fn();
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error,
      // A failure toast reads as "title — reason" through the error spy (#7012).
      failure: vi.fn((f: Parameters<typeof failureTo>[1]) => failureTo(error, f)),
      info: vi.fn(),
      progress: vi.fn(),
      dismiss: vi.fn(),
      promise: vi.fn(),
    },
  };
});

const mockedUpdateAgent = vi.mocked(api.updateAgent);
const mockedUpdateAgentForce = vi.mocked(api.updateAgentForce);

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

const CONFIG = { host: "prod-server-1" } as unknown as RemoteAgentConfig;

const HOSTS: ConnectedHost[] = [
  {
    clientId: "id-1",
    client: "staging-pc",
    clientVersion: "0.2.1",
    connectedSince: new Date(Date.now() - 43 * 60_000).toISOString(),
  },
  {
    clientId: "id-2",
    client: "macbook-anne",
    clientVersion: "0.2.1",
    connectedSince: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  },
];

function baseProps() {
  return {
    open: true,
    onOpenChange: vi.fn(),
    agentId: "agent-1",
    agentName: "prod-server-1",
    config: CONFIG,
    installedVersion: "0.2.1",
    availableVersion: "0.3.0",
    otherHosts: [] as ConnectedHost[],
  };
}

describe("UpdateAgentDialog", () => {
  beforeEach(() => {
    useAppStore.setState({ agentUpdatesWaiting: {} });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockedUpdateAgent.mockResolvedValue({
      kind: "deployed",
      success: true,
      installedVersion: "0.3.0",
    });
    mockedUpdateAgentForce.mockResolvedValue({
      kind: "deployed",
      success: true,
      installedVersion: "0.3.0",
    });
  });

  afterEach(async () => {
    // Async, so a result the dialog held until it closed is raised before the
    // mocks are cleared (#6718).
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders installed and available versions", () => {
    render(<UpdateAgentDialog {...baseProps()} />);
    const dialog = document.querySelector('[data-testid="update-agent-dialog"]');
    expect(dialog?.textContent).toContain("0.2.1");
    expect(dialog?.textContent).toContain("0.3.0");
  });

  it("opens with the shared Installed → Available block (#9962)", () => {
    render(<UpdateAgentDialog {...baseProps()} />);
    const versions = document.querySelector('[data-testid="update-agent-versions"]');
    expect(versions?.classList.contains("agent-version-change")).toBe(true);
    expect(versions?.textContent).toContain("Installedv0.2.1");
    expect(versions?.textContent).toContain("Availablev0.3.0");
  });

  it("omits the other-hosts warning and offers a plain Update when no other hosts", () => {
    render(<UpdateAgentDialog {...baseProps()} otherHosts={[]} />);
    expect(document.querySelector('[data-testid="update-agent-other-hosts"]')).toBeNull();
    const confirm = document.querySelector('[data-testid="update-agent-confirm"]');
    expect(confirm?.textContent).toContain("Update");
    expect(confirm?.textContent).not.toContain("Tell other");
  });

  it("renders the other-hosts warning listing connected hosts when non-empty", () => {
    render(<UpdateAgentDialog {...baseProps()} otherHosts={HOSTS} />);
    const warning = document.querySelector('[data-testid="update-agent-other-hosts"]');
    expect(warning).not.toBeNull();
    expect(warning?.textContent).toContain("staging-pc");
    expect(warning?.textContent).toContain("macbook-anne");
  });

  it("calls the other apps on the agent other termiHubs, never hosts (#7127)", () => {
    render(<UpdateAgentDialog {...baseProps()} otherHosts={HOSTS} />);
    const warning = document.querySelector('[data-testid="update-agent-other-hosts"]');
    expect(warning?.textContent).toContain("2 other termiHubs are connected to this agent:");
    expect(warning?.textContent).not.toMatch(/\bhosts?\b/);
    render(<UpdateAgentDialog {...baseProps()} otherHosts={[]} />);
    expect(document.body.textContent).toContain(
      "No other termiHub is connected. The update starts right away."
    );
  });

  it("says other hosts keep their sessions and are not cut off (#4037)", () => {
    // Each host runs its own agent worker: an update swaps the installed binary
    // and re-execs only this desktop's worker. The others keep running and move
    // to the new version when they reconnect (crates/agent/tests/self_update_integration.rs).
    render(<UpdateAgentDialog {...baseProps()} otherHosts={HOSTS} />);
    const warning = document.querySelector('[data-testid="update-agent-other-hosts"]');
    expect(warning?.textContent).toContain(
      "Their sessions keep running. They switch to the new version when they reconnect."
    );
    expect(warning?.textContent).not.toMatch(/cut|disconnect notice/i);
  });

  it("offers Tell other termiHubs and update only when the coordinated strategy sends a notice", () => {
    const coordinated = { ...CONFIG, updateStrategy: "coordinated" } as RemoteAgentConfig;
    render(<UpdateAgentDialog {...baseProps()} config={coordinated} otherHosts={HOSTS} />);
    const confirm = document.querySelector('[data-testid="update-agent-confirm"]');
    expect(confirm?.textContent).toContain("Tell other termiHubs and update");
  });

  it("offers a plain Update with other hosts when no notice is sent (immediate strategy)", () => {
    const immediate = { ...CONFIG, updateStrategy: "immediate" } as RemoteAgentConfig;
    render(<UpdateAgentDialog {...baseProps()} config={immediate} otherHosts={HOSTS} />);
    const confirm = document.querySelector('[data-testid="update-agent-confirm"]');
    expect(confirm?.textContent).toContain("Update");
    expect(confirm?.textContent).not.toContain("Tell other");
  });

  it("calls updateAgent (not force) when there are no other hosts", async () => {
    render(<UpdateAgentDialog {...baseProps()} otherHosts={[]} />);
    await act(async () => {
      (document.querySelector('[data-testid="update-agent-confirm"]') as HTMLElement).click();
    });
    expect(mockedUpdateAgent).toHaveBeenCalledTimes(1);
    expect(mockedUpdateAgent).toHaveBeenCalledWith("agent-1", CONFIG, {});
    expect(mockedUpdateAgentForce).not.toHaveBeenCalled();
  });

  it("calls updateAgentForce when other hosts are connected", async () => {
    render(<UpdateAgentDialog {...baseProps()} otherHosts={HOSTS} />);
    await act(async () => {
      (document.querySelector('[data-testid="update-agent-confirm"]') as HTMLElement).click();
    });
    expect(mockedUpdateAgentForce).toHaveBeenCalledTimes(1);
    expect(mockedUpdateAgentForce).toHaveBeenCalledWith("agent-1", CONFIG, {});
    expect(mockedUpdateAgent).not.toHaveBeenCalled();
  });

  it("closes after a successful update", async () => {
    const props = baseProps();
    render(<UpdateAgentDialog {...props} otherHosts={[]} />);
    await act(async () => {
      (document.querySelector('[data-testid="update-agent-confirm"]') as HTMLElement).click();
    });
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("draws the confirm button with the one update glyph (#8521)", () => {
    render(<UpdateAgentDialog {...baseProps()} />);
    const confirm = document.querySelector('[data-testid="update-agent-confirm"]');
    expect(confirm).not.toBeNull();
    // MEANING_ICONS.update, as the agent row, badge and strip draw it.
    expect(confirm!.querySelector("svg.lucide-circle-arrow-up")).toBeTruthy();
    expect(confirm!.querySelector("svg.lucide-arrow-up")).toBeNull();
  });

  it("confirms when Enter is pressed while Cancel is not focused (ConfirmDialog safe default)", async () => {
    const props = baseProps();
    render(<UpdateAgentDialog {...props} otherHosts={[]} />);
    const dialog = document.querySelector('[data-testid="update-agent-dialog"]') as HTMLElement;
    const confirm = document.querySelector('[data-testid="update-agent-confirm"]') as HTMLElement;
    await act(async () => {
      confirm.focus();
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(mockedUpdateAgent).toHaveBeenCalledTimes(1);
  });

  it("cancel closes the dialog without updating", () => {
    const props = baseProps();
    render(<UpdateAgentDialog {...props} />);
    act(() => {
      (document.querySelector('[data-testid="update-agent-cancel"]') as HTMLElement).click();
    });
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    expect(mockedUpdateAgent).not.toHaveBeenCalled();
  });

  it("closes and reports a coordinated (Unix) update result (#1616)", async () => {
    // A coordinated-strategy agent returns `kind: "coordinated"` rather than
    // `deployed`; the dialog must treat it as success and close.
    mockedUpdateAgent.mockResolvedValue({
      kind: "coordinated",
      applied: true,
      activeSessions: 0,
      notifiedClients: 2,
      allAcked: true,
      remainingClients: [],
    });
    const props = baseProps();
    const onUpdated = vi.fn();
    render(<UpdateAgentDialog {...props} otherHosts={[]} onUpdated={onUpdated} />);
    await act(async () => {
      (document.querySelector('[data-testid="update-agent-confirm"]') as HTMLElement).click();
    });
    expect(mockedUpdateAgent).toHaveBeenCalledTimes(1);
    expect(onUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "coordinated", notifiedClients: 2 })
    );
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("reports a rolled-back update as a failure that kept the previous agent (#5207)", async () => {
    mockedUpdateAgent.mockResolvedValue({
      kind: "rolledBack",
      reason: "the new agent binary failed to start (its --version check failed)",
      restoredVersion: "0.2.1",
      installedPath: ".local/bin/termihub-agent",
    });
    const props = baseProps();
    const onUpdated = vi.fn();
    render(<UpdateAgentDialog {...props} otherHosts={[]} onUpdated={onUpdated} />);
    await act(async () => {
      (document.querySelector('[data-testid="update-agent-confirm"]') as HTMLElement).click();
    });
    expect(onUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "rolledBack", restoredVersion: "0.2.1" })
    );
    // Not a success, and updating again would install the same binary: the
    // dialog closes rather than offer an Update that repeats it (#8521), and
    // the error names the kept version.
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    // The parent closes it; the failure toast follows the close (#6718).
    render(<UpdateAgentDialog {...props} open={false} />);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(
        /^Couldn't update the agent on “prod-server-1” — The new version did not start; v0\.2\.1 is running again\./
      )
    );
    // Raised once, in its own words: never the Button's generic fallback.
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("reports an installed-but-not-starting agent as a failure", async () => {
    mockedUpdateAgent.mockResolvedValue({
      kind: "deployed",
      success: false,
      installedVersion: null,
    });
    const props = baseProps();
    render(<UpdateAgentDialog {...props} otherHosts={[]} />);
    await act(async () => {
      (document.querySelector('[data-testid="update-agent-confirm"]') as HTMLElement).click();
    });
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    // The parent closes it; the failure toast follows the close (#6718).
    render(<UpdateAgentDialog {...props} open={false} />);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/^Couldn't .* — .*does not start/)
    );
  });

  it("reports an update that installed another version as a failure (#7668)", async () => {
    mockedUpdateAgent.mockResolvedValue({
      kind: "versionMismatch",
      expectedVersion: "0.3.0",
      installedVersion: "0.2.9",
      installedPath: ".local/bin/termihub-agent",
    });
    const props = baseProps();
    const onUpdated = vi.fn();
    render(<UpdateAgentDialog {...props} otherHosts={[]} onUpdated={onUpdated} />);
    await act(async () => {
      (document.querySelector('[data-testid="update-agent-confirm"]') as HTMLElement).click();
    });
    expect(onUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "versionMismatch", installedVersion: "0.2.9" })
    );
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    // The parent closes it; the failure toast follows the close (#6718).
    render(<UpdateAgentDialog {...props} open={false} />);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(
        /^Couldn't update the agent on “prod-server-1” — The agent now reports v0\.2\.9 instead of v0\.3\.0\./
      )
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("never claims success when the installed version is not the available one (#7668)", async () => {
    mockedUpdateAgent.mockResolvedValue({
      kind: "deployed",
      success: true,
      installedVersion: "0.2.9",
    });
    const props = baseProps();
    render(<UpdateAgentDialog {...props} otherHosts={[]} />);
    await act(async () => {
      (document.querySelector('[data-testid="update-agent-confirm"]') as HTMLElement).click();
    });
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    // The parent closes it; the failure toast follows the close (#6718).
    render(<UpdateAgentDialog {...props} open={false} />);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/reports v0\.2\.9 instead of v0\.3\.0/)
    );
  });

  it("treats a version with a build annotation as the available one (#7668)", async () => {
    mockedUpdateAgent.mockResolvedValue({
      kind: "deployed",
      success: true,
      installedVersion: "0.3.0 (branch: main)",
    });
    const props = baseProps();
    render(<UpdateAgentDialog {...props} otherHosts={[]} />);
    await act(async () => {
      (document.querySelector('[data-testid="update-agent-confirm"]') as HTMLElement).click();
    });
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps the dialog open when a deferred coordinated update reports active sessions", async () => {
    mockedUpdateAgent.mockResolvedValue({
      kind: "coordinated",
      applied: false,
      activeSessions: 3,
      notifiedClients: 1,
      allAcked: false,
      remainingClients: ["id-2"],
    });
    const props = baseProps();
    const onUpdated = vi.fn();
    render(<UpdateAgentDialog {...props} otherHosts={[]} onUpdated={onUpdated} />);
    await act(async () => {
      (document.querySelector('[data-testid="update-agent-confirm"]') as HTMLElement).click();
    });
    // Deferred is still a successful dispatch — the dialog closes and reports it.
    expect(onUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "coordinated", applied: false, activeSessions: 3 })
    );
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  describe("result message (#6718)", () => {
    /** The dialog under a parent that really closes it, as the agent row does. */
    function Host({ onSetupAgent }: { onSetupAgent?: () => void }) {
      const [open, setOpen] = useState(true);
      return (
        <UpdateAgentDialog
          {...baseProps()}
          open={open}
          onOpenChange={setOpen}
          onSetupAgent={onSetupAgent}
        />
      );
    }

    async function confirm(props: { onSetupAgent?: () => void } = {}) {
      render(<Host {...props} />);
      await act(async () => {
        (document.querySelector('[data-testid="update-agent-confirm"]') as HTMLElement).click();
      });
    }

    it("shows a plain update's result as a toast after the dialog closed", async () => {
      const calls = recordToastCalls(vi.mocked(toast.success));
      await confirm();
      expect(document.querySelector('[data-testid="update-agent-dialog"]')).toBeNull();
      expect(calls).toEqual([
        { message: "Updated the agent on prod-server-1 to v0.3.0.", inline: false },
      ]);
    });

    it("shows an applied coordinated update's result as a toast after the dialog closed", async () => {
      mockedUpdateAgent.mockResolvedValue({
        kind: "coordinated",
        applied: true,
        activeSessions: 0,
        notifiedClients: 2,
        allAcked: true,
        remainingClients: [],
      });
      const calls: { title: string; inline: boolean }[] = [];
      vi.mocked(toast.progress).mockImplementation((spec) => {
        calls.push({ title: spec.title, inline: inlineStatusLive() });
        return spec.id;
      });
      await confirm();
      // Progress, not success (#7126): it resolves once the agent is back. The
      // shared progress toast offers Hide (#9497).
      expect(calls).toEqual([{ title: "Updating the agent on prod-server-1…", inline: false }]);
      expect(vi.mocked(toast.progress).mock.calls[0][0].description).toContain(
        "2 other termiHubs were told"
      );
      expect(toast.success).not.toHaveBeenCalled();
      expect(useAppStore.getState().agentUpdatesWaiting["agent-1"]?.phase).toBe("applying");
    });

    it("keeps a deferred coordinated update visible on the agent instead of a toast", async () => {
      mockedUpdateAgent.mockResolvedValue({
        kind: "coordinated",
        applied: false,
        activeSessions: 3,
        notifiedClients: 1,
        allAcked: false,
        remainingClients: ["id-2"],
      });
      await confirm();
      expect(toast.info).not.toHaveBeenCalled();
      expect(useAppStore.getState().agentUpdatesWaiting["agent-1"]).toMatchObject({
        phase: "waiting",
        activeSessions: 3,
      });
    });

    const LEGACY_COMMAND =
      "systemctl disable --now termihub-agent; rm /etc/systemd/system/termihub-agent.service; systemctl daemon-reload";

    it("says when the update left the legacy root service in place (#7774)", async () => {
      mockedUpdateAgent.mockResolvedValue({
        kind: "deployed",
        success: true,
        installedVersion: "0.3.0",
        legacyServiceCommand: LEGACY_COMMAND,
      });
      const calls = recordToastCalls(vi.mocked(toast.info));
      await confirm();
      expect(document.querySelector('[data-testid="update-agent-dialog"]')).toBeNull();
      expect(calls).toEqual([
        {
          message: "A root service from an earlier setup is still running on prod-server-1",
          inline: false,
        },
      ]);
      const opts = vi.mocked(toast.info).mock.calls[0][1];
      expect(opts?.description).toBe(
        "It runs the agent as root. The agent's row keeps this warning until the service is gone."
      );
      expect(opts?.details).toBeUndefined();
      expect(opts?.duration).toBe(Infinity);
      expect(opts?.testId).toBe("update-agent-legacy-service-agent-1");
      // The update itself still succeeded.
      expect(toast.success).toHaveBeenCalledWith("Updated the agent on prod-server-1 to v0.3.0.");
    });

    /** The options of the legacy service note raised by an update that left it. */
    async function legacyNoteOptions(props: { onSetupAgent?: () => void } = {}) {
      mockedUpdateAgent.mockResolvedValue({
        kind: "deployed",
        success: true,
        installedVersion: "0.3.0",
        legacyServiceCommand: LEGACY_COMMAND,
      });
      await confirm(props);
      const opts = vi.mocked(toast.info).mock.calls[0][1];
      expect(opts).toBeDefined();
      return opts!;
    }

    it("offers Set up agent on the legacy root service note (#7821)", async () => {
      const onSetupAgent = vi.fn();
      const opts = await legacyNoteOptions({ onSetupAgent });
      expect(opts.action?.label).toBe("Set up agent…");
      expect(opts.action?.testId).toBe("update-agent-legacy-service-agent-1-setup");
      opts.action?.onClick();
      expect(onSetupAgent).toHaveBeenCalledTimes(1);
    });

    it("offers no Set up agent button without a way to open it (#7821)", async () => {
      const opts = await legacyNoteOptions();
      expect(opts.action).toBeUndefined();
    });

    it("leaves Copy command to the agent row, not the toast's closing slot (#7858)", async () => {
      // The cancel slot closes the toast: copying must not close the only warning.
      const opts = await legacyNoteOptions({ onSetupAgent: vi.fn() });
      expect(opts.cancel).toBeUndefined();
    });

    it("says nothing about a legacy service the update removed (#7774)", async () => {
      await confirm();
      expect(toast.info).not.toHaveBeenCalled();
    });

    it("notes the legacy root service after a rolled-back update too (#7774)", async () => {
      mockedUpdateAgent.mockResolvedValue({
        kind: "rolledBack",
        reason: "the new agent binary failed to start",
        restoredVersion: "0.2.1",
        legacyServiceCommand: LEGACY_COMMAND,
      });
      await confirm();
      // The failure closes the dialog (#8521); the note follows it.
      expect(document.querySelector('[data-testid="update-agent-dialog"]')).toBeNull();
      expect(toast.info).toHaveBeenCalledWith(
        "A root service from an earlier setup is still running on prod-server-1",
        expect.objectContaining({ id: "agent-legacy-service-agent-1" })
      );
    });

    it.each([
      [
        "update_signature_rejected",
        /^Couldn't verify the update for “prod-server-1” — .*signature check/,
      ],
      ["update_unauthorized", /^Couldn't update the agent on “prod-server-1” — .*isn't allowed/],
    ])("words a %s refusal and closes the dialog (#7126, #8521)", async (code, pattern) => {
      mockedUpdateAgent.mockRejectedValue({
        code,
        message: "Remote agent error: refused",
        details: null,
      });
      await confirm();
      // Updating again would be refused the same way: no Update to press again.
      expect(document.querySelector('[data-testid="update-agent-dialog"]')).toBeNull();
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(pattern));
      expect(toast.error).not.toHaveBeenCalledWith(
        expect.stringContaining("Couldn't complete that action")
      );
    });

    it.each([
      [
        "rolled back",
        { kind: "rolledBack", reason: "did not start", restoredVersion: "0.2.1" },
        "rolledBack",
        true,
      ],
      [
        "not starting",
        { kind: "deployed", success: false, installedVersion: null },
        "notStarting",
        false,
      ],
    ] as const)(
      "closes after a %s update and offers Set up agent… on the toast (#8521)",
      async (_name, result, kind, exportsLog) => {
        mockedUpdateAgent.mockResolvedValue(result as never);
        const onSetupAgent = vi.fn();
        await confirm({ onSetupAgent });
        expect(document.querySelector('[data-testid="update-agent-dialog"]')).toBeNull();
        expect(toast.failure).toHaveBeenCalledTimes(1);
        const failure = vi.mocked(toast.failure).mock.calls[0][0];
        expect(failure.testId).toBe(`update-agent-error-agent-1-${kind}`);
        // Retrying would repeat it: no Retry.
        expect(failure.retry).toBeUndefined();
        // The next step the toast names is its button, the strip's "Set up agent…".
        expect(failure.action?.label).toBe("Set up agent…");
        expect(failure.action?.testId).toBe("update-agent-error-agent-1-setup");
        failure.action?.onClick();
        expect(onSetupAgent).toHaveBeenCalledTimes(1);
        // The log stays one click away where it helps: the link (#9110).
        expect(failure.cancel).toBeUndefined();
        expect(failure.link?.testId).toBe(
          exportsLog ? "update-agent-error-agent-1-diagnostics" : undefined
        );
      }
    );

    it("keeps the dialog open after an unexplained failure, so Update tries again", async () => {
      mockedUpdateAgent.mockRejectedValue({
        code: "remote_error",
        message: "Remote agent error: Failed to apply update: Connection reset by peer",
        details: null,
      });
      await confirm({ onSetupAgent: vi.fn() });
      expect(document.querySelector('[data-testid="update-agent-dialog"]')).not.toBeNull();
      const failure = vi.mocked(toast.failure).mock.calls[0][0];
      expect(failure.action).toBeUndefined();
    });

    it("keeps the dialog open after a full disk: once space is freed, Update can work", async () => {
      mockedUpdateAgent.mockRejectedValue({
        code: "disk_full",
        message: "No space left on device",
        details: null,
      });
      await confirm();
      expect(document.querySelector('[data-testid="update-agent-dialog"]')).not.toBeNull();
    });

    it("tells a refused downgrade there is nothing to do, not a failure (#8244)", async () => {
      mockedUpdateAgent.mockRejectedValue({
        code: "update_downgrade_refused",
        message: "Remote agent error: refused",
        details: null,
      });
      await confirm();
      // Nothing to do: the dialog closes rather than offer the same update again.
      expect(document.querySelector('[data-testid="update-agent-dialog"]')).toBeNull();
      expect(toast.error).not.toHaveBeenCalled();
      expect(toast.info).toHaveBeenCalledWith(
        "No update needed on prod-server-1",
        expect.objectContaining({ description: expect.stringMatching(/is newer than/) })
      );
    });
  });
});
