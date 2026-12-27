import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  agentSetupToastId,
  forgetBackgroundSetupToast,
  settleBackgroundSetupToast,
  showBackgroundSetupToast,
  stepBackgroundSetupToast,
} from "./agentSetupToast";

const cancelAgentSetup = vi.hoisted(() => vi.fn(async (_agentId: string) => true));
vi.mock("@/services/api", () => ({ cancelAgentSetup }));

const toastMock = vi.hoisted(() => ({
  progress: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  failure: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("@/components/ui", () => ({ toast: toastMock }));

const ID = agentSetupToastId("a");

describe("agentSetupToast — one surface for a setup whose dialog closed (#6721)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    forgetBackgroundSetupToast("a");
  });

  it("reports nothing for a setup whose dialog is still open", () => {
    expect(settleBackgroundSetupToast("a", "done", "ok")).toBe(false);
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("shows one progress toast that resolves in place when the setup ends", () => {
    showBackgroundSetupToast("a", "box");
    expect(toastMock.progress).toHaveBeenCalledWith(
      expect.objectContaining({ id: ID, title: "Setting up the agent on box…" })
    );
    // In-flight steps keep it loading.
    expect(settleBackgroundSetupToast("a", "upload", "Uploading…")).toBe(false);
    expect(settleBackgroundSetupToast("a", "done", "ok")).toBe(true);
    expect(toastMock.success).toHaveBeenCalledWith("Agent installed on box", { id: ID });
    // Settled once: a later step is not reported again.
    expect(settleBackgroundSetupToast("a", "done", "ok")).toBe(false);
  });

  it.each([
    ["error", "Couldn't set up the agent on “box”"],
    ["failed", "Couldn't set up the agent on “box”"],
    ["cancelled", "Agent setup on “box” was canceled"],
  ] as const)("resolves '%s' into one failure toast, the message as its reason", (step, title) => {
    showBackgroundSetupToast("a", "box");
    expect(settleBackgroundSetupToast("a", step, "why")).toBe(true);
    expect(toastMock.failure).toHaveBeenCalledWith(
      expect.objectContaining({ title, reason: "why", id: ID })
    );
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it.each([
    ["unknown", "info", "Agent setup on box: outcome unknown. why"],
    ["sent", "info", "Agent setup on box continues in its setup tab"],
  ] as const)("resolves '%s' into one %s toast", (step, kind, text) => {
    showBackgroundSetupToast("a", "box");
    expect(settleBackgroundSetupToast("a", step, "why")).toBe(true);
    expect(toastMock[kind]).toHaveBeenCalledWith(text, { id: ID });
  });
});

describe("agentSetupToast — plain failure copy (#7881)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    forgetBackgroundSetupToast("a");
  });

  it("says a known failure in plain words with one next step, the raw text behind Details", () => {
    showBackgroundSetupToast("a", "box");
    expect(settleBackgroundSetupToast("a", "error", "HTTP 404 for https://x", "notPublished")).toBe(
      true
    );
    const shown = toastMock.failure.mock.calls[0][0];
    expect(shown.title).toBe("Couldn't set up the agent on “box”");
    expect(shown.reason).toBe("No agent build is published for this version");
    expect(shown.next).toMatch(/local file/i);
    expect(shown.details).toEqual(["HTTP 404 for https://x"]);
    expect(shown.id).toBe(ID);
  });

  it("dismisses the loading toast when the shell ended without installing (#8520)", () => {
    showBackgroundSetupToast("a", "box");
    expect(settleBackgroundSetupToast("a", "ended", "exit 1")).toBe(true);
    expect(toastMock.dismiss).toHaveBeenCalledWith(ID);
    expect(settleBackgroundSetupToast("a", "ended", "exit 1")).toBe(false);
  });

  it.each(["done", "installed", "error", "failed", "cancelled", "unknown", "ended", "sent"])(
    "never leaves the loading toast pending after '%s' (#8520)",
    (step) => {
      showBackgroundSetupToast("a", "box");
      expect(settleBackgroundSetupToast("a", step, "why")).toBe(true);
      // Settled: nothing is left for a later step to resolve.
      expect(settleBackgroundSetupToast("a", step, "why")).toBe(false);
    }
  );
});

describe("agentSetupToast — the shared progress toast (#9497)", () => {
  /** The spec of the last progress toast shown. */
  const lastSpec = () =>
    toastMock.progress.mock.calls[toastMock.progress.mock.calls.length - 1][0] as {
      title: string;
      description?: string;
      onStop?: () => void;
      stopLabel?: string;
    };

  beforeEach(() => {
    vi.clearAllMocks();
    forgetBackgroundSetupToast("a");
  });

  it("says the step the setup was on when its dialog closed, and each step after", () => {
    showBackgroundSetupToast("a", "box", "Step 2 of 5 · Getting the agent");
    expect(lastSpec().description).toBe("Step 2 of 5 · Getting the agent");
    expect(stepBackgroundSetupToast("a", "Step 3 of 5 · Uploading the agent")).toBe(true);
    expect(lastSpec()).toMatchObject({
      title: "Setting up the agent on box…",
      description: "Step 3 of 5 · Uploading the agent",
    });
  });

  it("says no step for a setup whose dialog is still open", () => {
    expect(stepBackgroundSetupToast("a", "Uploading the agent")).toBe(false);
    expect(toastMock.progress).not.toHaveBeenCalled();
  });

  it("offers Cancel, which cancels the setup on the backend and says it is canceling", () => {
    showBackgroundSetupToast("a", "box");
    expect(lastSpec().stopLabel).toBe("Cancel");
    lastSpec().onStop?.();
    expect(cancelAgentSetup).toHaveBeenCalledWith("a");
    expect(lastSpec().title).toBe("Canceling the agent setup on box…");
    // The backend's `cancelled` step still resolves it.
    expect(settleBackgroundSetupToast("a", "cancelled", "stopped")).toBe(true);
    expect(toastMock.failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Agent setup on “box” was canceled", id: ID })
    );
  });

  it("says so when the cancel could not be sent", async () => {
    cancelAgentSetup.mockRejectedValueOnce(new Error("gone"));
    showBackgroundSetupToast("a", "box");
    lastSpec().onStop?.();
    await vi.waitFor(() =>
      expect(toastMock.failure).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Couldn't cancel the agent setup", id: ID })
      )
    );
  });
});
