import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  agentSetupToastId,
  forgetBackgroundSetupToast,
  settleBackgroundSetupToast,
  showBackgroundSetupToast,
} from "./agentSetupToast";

const toastMock = vi.hoisted(() => ({
  loading: vi.fn(),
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

  it("shows one loading toast that resolves in place when the setup ends", () => {
    showBackgroundSetupToast("a", "box");
    expect(toastMock.loading).toHaveBeenCalledWith("Setting up the agent on box…", { id: ID });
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
    expect(toastMock.failure).toHaveBeenCalledWith({ title, reason: "why", id: ID });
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
