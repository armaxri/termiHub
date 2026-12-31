import { describe, it, expect } from "vitest";
import {
  isDownloadFailure,
  setupFailureKindOfError,
  setupFailureToast,
  setupFailureView,
  setupStepLabel,
  setupStepView,
} from "./agentSetupProgress";

describe("setupStepView (#6647)", () => {
  it("numbers a step within its run", () => {
    const view = setupStepView({ step: "upload", stepIndex: 2, stepTotal: 4 });
    expect(view.heading).toBe("Step 2 of 4 · Uploading the agent");
    expect(view.fraction).toBeNull();
    expect(view.bytesText).toBeNull();
  });

  it("shows the label alone without a count", () => {
    expect(setupStepView({ step: "connect" }).heading).toBe("Connecting to the host");
  });

  it("shows upload bytes in readable sizes with a percentage", () => {
    const view = setupStepView({
      step: "upload",
      stepIndex: 3,
      stepTotal: 5,
      bytesSent: 2 * 1024 * 1024,
      bytesTotal: 8 * 1024 * 1024,
    });
    expect(view.fraction).toBe(0.25);
    expect(view.bytesText).toBe("2.0 MB of 8.0 MB · 25%");
  });

  it("ignores a zero total", () => {
    const view = setupStepView({ step: "upload", bytesSent: 0, bytesTotal: 0 });
    expect(view.fraction).toBeNull();
  });

  it("keeps an unknown step id as is", () => {
    expect(setupStepLabel("verify")).toBe("verify");
  });
});

describe("setupFailureView (#6647)", () => {
  it("names a kind and one next step, keeping the raw text as details", () => {
    const view = setupFailureView("noWriteAccess", "Upload failed: Permission denied");
    expect(view.title).toBe("No write access on the host");
    expect(view.nextStep).toContain("~/.local/bin");
    expect(view.details).toBe("Upload failed: Permission denied");
  });

  it("falls back to a generic failure without a kind", () => {
    expect(setupFailureView(undefined, "boom")).toMatchObject({
      kind: "other",
      title: "Setup failed",
      details: "boom",
    });
  });

  it.each([
    ["unreachable", "Cannot reach the host"],
    ["signInRejected", "Sign-in was rejected"],
    ["diskFull", "The host's disk is full"],
    ["unsupportedArchitecture", "No agent for this host's platform"],
    ["downloadFailed", "Could not download the agent"],
    ["invalidInstallPath", "The install path cannot be used"],
  ] as const)("titles %s", (kind, title) => {
    expect(setupFailureView(kind, "x").title).toBe(title);
  });
});

describe("unsupported architecture next step (#9973)", () => {
  it("points at the build under Details and says agent file", () => {
    const { nextStep } = setupFailureView("unsupportedArchitecture", "x");
    expect(nextStep).toBe(
      "Pick the host's build under Details, or use an agent file built for its processor."
    );
    expect(nextStep).not.toMatch(/binary|above/);
  });
});

describe("setupFailureKindOfError (#6647)", () => {
  it("reads a rejected sign-in from the error code", () => {
    expect(setupFailureKindOfError({ code: "auth_failed", message: "denied" })).toBe(
      "signInRejected"
    );
  });

  it.each(["refused", "unreachable", "dns", "timeout"])("reads %s as unreachable", (code) => {
    expect(setupFailureKindOfError({ code, message: "x" })).toBe("unreachable");
  });

  it("does not guess from text", () => {
    expect(setupFailureKindOfError("Connection refused")).toBe("other");
  });
});

describe("download failures (#7881)", () => {
  it("tells an unpublished build apart from a network problem", () => {
    const notPublished = setupFailureView("notPublished", "HTTP 404 Not Found");
    expect(notPublished.title).toBe("No agent build is published for this version");
    expect(notPublished.nextStep).toMatch(/local file/i);
    expect(notPublished.nextStep).not.toMatch(/internet|connection/i);
    expect(notPublished.details).toBe("HTTP 404 Not Found");

    const network = setupFailureView("downloadFailed", "connection refused");
    expect(network.nextStep).toMatch(/internet connection/i);
  });

  it.each([
    ["downloadFailed", true],
    ["notPublished", true],
    ["unreachable", false],
    ["other", false],
    [undefined, false],
  ] as const)("counts %s as a failed download: %s", (kind, expected) => {
    expect(isDownloadFailure(kind)).toBe(expected);
  });
});

describe("setupFailureToast (#7881)", () => {
  it("names a known failure in plain words, the raw text behind Details", () => {
    expect(setupFailureToast("box", "notPublished", "HTTP 404 for https://x")).toEqual({
      title: "Couldn't set up the agent on “box”",
      reason: "No agent build is published for this version",
      next: setupFailureView("notPublished", "").nextStep,
      details: ["HTTP 404 for https://x"],
    });
  });

  it.each([undefined, null, "other"] as const)(
    "keeps the raw text as the reason when the kind (%s) says nothing more",
    (kind) => {
      expect(setupFailureToast("box", kind, "why")).toEqual({
        title: "Couldn't set up the agent on “box”",
        reason: "why",
      });
    }
  );
});
