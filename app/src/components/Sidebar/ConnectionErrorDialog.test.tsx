import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ConnectionErrorDialog } from "./ConnectionErrorDialog";
import type { ClassifiedAgentError } from "@/utils/classifyAgentError";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

function makeError(
  category: ClassifiedAgentError["category"],
  overrides: Partial<ClassifiedAgentError> = {}
): ClassifiedAgentError {
  return {
    category,
    title: "Test Title",
    message: "Test message",
    rawError: "raw error",
    kind: "other",
    hint: null,
    ...overrides,
  };
}

describe("ConnectionErrorDialog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  describe("Force Reconnect button", () => {
    it("shows Force Reconnect button for already-connected category", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("already-connected")}
          onForceReconnect={vi.fn()}
        />
      );

      expect(
        document.querySelector('[data-testid="connection-error-force-reconnect"]')
      ).not.toBeNull();
    });

    it("does not show Force Reconnect for unknown category", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("unknown")}
          onForceReconnect={vi.fn()}
        />
      );

      expect(document.querySelector('[data-testid="connection-error-force-reconnect"]')).toBeNull();
    });

    it("does not show Force Reconnect for agent-missing category", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("agent-missing")}
          onForceReconnect={vi.fn()}
        />
      );

      expect(document.querySelector('[data-testid="connection-error-force-reconnect"]')).toBeNull();
    });

    it("does not show Force Reconnect when onForceReconnect is not provided", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("already-connected")}
        />
      );

      expect(document.querySelector('[data-testid="connection-error-force-reconnect"]')).toBeNull();
    });

    it("calls onForceReconnect when button is clicked", () => {
      const onForceReconnect = vi.fn();
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("already-connected")}
          onForceReconnect={onForceReconnect}
        />
      );

      act(() => {
        (
          document.querySelector('[data-testid="connection-error-force-reconnect"]') as HTMLElement
        ).click();
      });

      expect(onForceReconnect).toHaveBeenCalledOnce();
    });

    it("closes dialog when Force Reconnect is clicked", () => {
      const onOpenChange = vi.fn();
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={onOpenChange}
          error={makeError("already-connected")}
          onForceReconnect={vi.fn()}
        />
      );

      act(() => {
        (
          document.querySelector('[data-testid="connection-error-force-reconnect"]') as HTMLElement
        ).click();
      });

      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("does not call onForceReconnect when Close is clicked", () => {
      const onForceReconnect = vi.fn();
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("already-connected")}
          onForceReconnect={onForceReconnect}
        />
      );

      act(() => {
        (document.querySelector('[data-testid="connection-error-close"]') as HTMLElement).click();
      });

      expect(onForceReconnect).not.toHaveBeenCalled();
    });
  });

  describe("error content", () => {
    it("displays the error title and message", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("already-connected", {
            title: "Already connected",
            message: "This agent is already connected.",
          })}
          onForceReconnect={vi.fn()}
        />
      );

      expect(document.querySelector('[data-testid="connection-error-title"]')?.textContent).toBe(
        "Already connected"
      );
      expect(document.querySelector('[data-testid="connection-error-message"]')?.textContent).toBe(
        "This agent is already connected."
      );
    });

    it("does not render when error is null", () => {
      render(<ConnectionErrorDialog open={true} onOpenChange={vi.fn()} error={null} />);

      expect(document.querySelector('[data-testid="connection-error-title"]')).toBeNull();
    });
  });

  describe("Setup Agent button (existing behavior)", () => {
    it("shows Setup Agent button for agent-missing when onSetupAgent provided", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("agent-missing")}
          onSetupAgent={vi.fn()}
        />
      );

      expect(document.querySelector('[data-testid="connection-error-setup-agent"]')).not.toBeNull();
    });

    it("shows Update agent for agent-outdated when onSetupAgent provided (#7127)", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("agent-outdated")}
          onSetupAgent={vi.fn()}
        />
      );

      const button = document.querySelector('[data-testid="connection-error-setup-agent"]');
      expect(button?.textContent).toBe("Update agent");
    });

    it("keeps Set up agent for agent-missing", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("agent-missing")}
          onSetupAgent={vi.fn()}
        />
      );

      const button = document.querySelector('[data-testid="connection-error-setup-agent"]');
      expect(button?.textContent).toBe("Set up agent");
    });

    it("does not show Force Reconnect alongside Setup Agent for agent-missing", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("agent-missing")}
          onSetupAgent={vi.fn()}
          onForceReconnect={vi.fn()}
        />
      );

      expect(document.querySelector('[data-testid="connection-error-setup-agent"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="connection-error-force-reconnect"]')).toBeNull();
    });
  });

  // #5851: a host without the agent is a next step, not an error.
  describe("agent not installed", () => {
    const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    async function renderMissing(host?: string) {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("agent-missing", { title: "Agent not installed" })}
          onSetupAgent={vi.fn()}
          host={host}
        />
      );
      // The modal moves focus once its focus scope mounts.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
    }

    it("names the host in the title and the message", async () => {
      await renderMissing("build-01");
      expect(q("connection-error-title")?.textContent).toBe("Agent not installed on build-01");
      expect(q("connection-error-message")?.textContent).toContain("SSH reached build-01");
    });

    it("shows a neutral info icon, not the warning triangle", async () => {
      await renderMissing("build-01");
      const icon = q("connection-error-icon");
      expect(icon?.getAttribute("data-icon")).toBe("info");
      expect(icon?.getAttribute("class")).toContain("connection-error-dialog__icon--info");
    });

    it("starts focused on Set up agent", async () => {
      await renderMissing("build-01");
      expect(document.activeElement).toBe(q("connection-error-setup-agent"));
    });

    it("keeps the warning triangle for a real failure", async () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("unreachable")}
          host="build-01"
        />
      );
      expect(q("connection-error-icon")?.getAttribute("data-icon")).toBe("alert");
      expect(q("connection-error-title")?.textContent).toBe("Test Title");
    });
  });

  // The dialog offers the next steps the agent's row offers (#6591).
  describe("next steps of SSH failures (#6591)", () => {
    const q = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

    it.each(["unreachable", "refused", "dns", "timeout", "auth-failure"] as const)(
      "offers Edit connection as the primary action for %s",
      (category) => {
        const onEditConnection = vi.fn();
        const onOpenChange = vi.fn();
        render(
          <ConnectionErrorDialog
            open={true}
            onOpenChange={onOpenChange}
            error={makeError(category)}
            onEditConnection={onEditConnection}
            onReviewKey={vi.fn()}
          />
        );
        const edit = q("connection-error-edit");
        expect(edit?.textContent).toBe("Edit remote agent");
        expect(edit?.className).toContain("primary");
        expect(q("connection-error-review-key")).toBeNull();
        act(() => edit?.click());
        expect(onEditConnection).toHaveBeenCalledTimes(1);
        expect(onOpenChange).toHaveBeenCalledWith(false);
      }
    );

    it("offers Review key first and Edit connection for a rejected host key", () => {
      const onReviewKey = vi.fn();
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("host-key-rejected", { kind: "host-key-rejected" })}
          onEditConnection={vi.fn()}
          onReviewKey={onReviewKey}
        />
      );
      expect(q("connection-error-edit")?.className).not.toContain("primary");
      const review = q("connection-error-review-key");
      expect(review?.textContent).toBe("Review key");
      act(() => review?.click());
      expect(onReviewKey).toHaveBeenCalledTimes(1);
    });

    it("shows the ssh-agent start command to copy when the agent is not ready", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("agent-auth", {
            kind: "agent-auth",
            hint: { title: "SSH agent not ready", text: "run:", command: "eval $(ssh-agent)" },
          })}
          onEditConnection={vi.fn()}
        />
      );
      expect(document.body.textContent).toContain("eval $(ssh-agent)");
      expect(q("connection-error-copy-command")).not.toBeNull();
      expect(q("connection-error-edit")).not.toBeNull();
    });

    // This computer's ssh-agent, set up first as on the row (#9467).
    it("leads with Set up SSH agent and names the local side when the agent is not ready", () => {
      const onSshAgentSetup = vi.fn();
      const onOpenChange = vi.fn();
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={onOpenChange}
          error={makeError("agent-auth", {
            kind: "agent-auth",
            title: "SSH agent not ready",
            hint: { title: "SSH agent not ready", text: "run:", command: "eval $(ssh-agent)" },
          })}
          onEditConnection={vi.fn()}
          onSshAgentSetup={onSshAgentSetup}
        />
      );
      expect(q("connection-error-message")?.textContent).toBe(
        "Your SSH key agent isn't running or has no keys on this computer. " +
          "Use “Set up SSH agent”, or run this in a terminal:"
      );
      expect(q("connection-error-edit")?.className).not.toContain("primary");
      const setUp = q("connection-error-ssh-agent-setup");
      expect(setUp?.textContent).toBe("Set up SSH agent");
      expect(document.activeElement).toBe(setUp);
      act(() => setUp?.click());
      expect(onSshAgentSetup).toHaveBeenCalledTimes(1);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("offers no Edit connection for an unknown failure or without a handler", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("unknown")}
          onEditConnection={vi.fn()}
        />
      );
      expect(q("connection-error-edit")).toBeNull();
      render(
        <ConnectionErrorDialog open={true} onOpenChange={vi.fn()} error={makeError("refused")} />
      );
      expect(q("connection-error-edit")).toBeNull();
    });
  });

  // A host that is not there is pinged or looked up next (#6833).
  describe("network tool next step (#6833)", () => {
    const q = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

    it.each([
      ["unreachable", "ping", "Ping host"],
      ["timeout", "ping", "Ping host"],
      ["dns", "dns-lookup", "Look up host"],
    ] as const)("offers %s a %s step", (category, tool, label) => {
      const onNetworkStep = vi.fn();
      const onOpenChange = vi.fn();
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={onOpenChange}
          error={makeError(category)}
          onEditConnection={vi.fn()}
          onNetworkStep={onNetworkStep}
        />
      );
      const step = q(`connection-error-${tool}`);
      expect(step?.textContent).toBe(label);
      // Edit connection stays the primary action.
      expect(q("connection-error-edit")?.className).toContain("primary");
      act(() => step?.click());
      expect(onNetworkStep).toHaveBeenCalledWith(tool);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("offers no network step for a refused connect or without a handler", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("refused")}
          onNetworkStep={vi.fn()}
        />
      );
      expect(q("connection-error-ping")).toBeNull();
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("unreachable")}
        />
      );
      expect(q("connection-error-ping")).toBeNull();
    });
  });

  // #7859: a revoked host key shows the refused key to copy; Edit connection
  // stays, but not as the emphasised action.
  describe("revoked host key", () => {
    const key = { keyType: "ssh-ed25519", fingerprint: "SHA256:abcdEFGH1234" };
    const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    it("shows the refused key and keeps Edit connection secondary", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("host-key-revoked", { refusedHostKey: key })}
          onEditConnection={vi.fn()}
        />
      );
      expect(q("connection-error-refused-key-type")?.textContent).toBe("ssh-ed25519");
      expect(q("connection-error-refused-key-fingerprint")?.textContent).toBe(key.fingerprint);
      expect(q("connection-error-refused-key-copy")?.getAttribute("aria-label")).toBe(
        "Copy fingerprint"
      );
      const edit = q("connection-error-edit");
      expect(edit?.className).toContain("ui-btn--secondary");
      expect(edit?.className).not.toContain("ui-btn--primary");
    });

    it("shows no key facts when the refusal named no key", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("host-key-revoked")}
          onEditConnection={vi.fn()}
        />
      );
      expect(q("connection-error-refused-key")).toBeNull();
      expect(q("connection-error-edit")?.className).not.toContain("ui-btn--primary");
    });
  });

  // #10131: a secret typed wrong is typed again first, as on the row.
  describe("a rejected sign-in", () => {
    const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    it("leads with Sign in again… for a rejected password, Edit second", () => {
      const onSignInAgain = vi.fn();
      const onOpenChange = vi.fn();
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={onOpenChange}
          error={makeError("auth-failure", { kind: "auth", authMethod: "password" })}
          onEditConnection={vi.fn()}
          onSignInAgain={onSignInAgain}
        />
      );
      const signIn = q("connection-error-sign-in-again");
      expect(signIn?.textContent).toBe("Sign in again…");
      expect(signIn?.className).toContain("primary");
      expect(q("connection-error-edit")?.className).not.toContain("primary");
      act(() => signIn?.click());
      expect(onSignInAgain).toHaveBeenCalledTimes(1);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("offers no Sign in again… for a method the server refuses", () => {
      render(
        <ConnectionErrorDialog
          open={true}
          onOpenChange={vi.fn()}
          error={makeError("auth-failure", { kind: "auth-method", authMethod: "password" })}
          onEditConnection={vi.fn()}
          onSignInAgain={vi.fn()}
        />
      );
      expect(q("connection-error-sign-in-again")).toBeNull();
      expect(q("connection-error-edit")?.className).toContain("primary");
    });
  });
});
