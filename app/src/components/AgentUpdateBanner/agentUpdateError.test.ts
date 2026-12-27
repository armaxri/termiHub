import { describe, it, expect, vi, beforeEach } from "vitest";
import { Info } from "lucide-react";
import {
  AGENT_UPDATE_FAILURE_KINDS,
  AGENT_UPDATE_MEANING_LOOK,
  agentUpdateFailureKind,
  agentUpdateOutcomeMeaning,
  describeAgentUpdateFailure,
  describeRefusedUpdate,
  isRefusedKind,
  offersSetup,
  reportAgentUpdateFailure,
  updateAgainRepeats,
} from "./agentUpdateError";
import { useDiagnosticsDialogStore } from "@/components/Diagnostics/diagnosticsDialogStore";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { FAILURE_REASON_MAX } from "@/components/ui/Toast/failureReason";

const toastMocks = vi.hoisted(() => ({ failure: vi.fn(), info: vi.fn(), dismiss: vi.fn() }));
const surface = vi.hoisted(() => ({ showing: false }));

vi.mock("@/components/Sidebar/outcomeSurface", () => ({
  outcomeSurfaceShowing: vi.fn(() => surface.showing),
}));

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: toastMocks };
});

const CTX = { agentName: "prod-box", restoredVersion: "0.3.0" };

describe("agentUpdateFailureKind (#7126)", () => {
  it("reads the agent's refusals from the typed IPC code", () => {
    expect(agentUpdateFailureKind({ code: "update_signature_rejected", message: "x" })).toBe(
      "signature"
    );
    expect(agentUpdateFailureKind({ code: "update_downgrade_refused", message: "x" })).toBe(
      "downgrade"
    );
    expect(agentUpdateFailureKind({ code: "update_unauthorized", message: "x" })).toBe(
      "unauthorized"
    );
  });

  it("reads a full disk or a missing write access from the typed code (#7882)", () => {
    expect(agentUpdateFailureKind({ code: "disk_full", message: "x" })).toBe("diskFull");
    expect(agentUpdateFailureKind({ code: "permission_denied", message: "x" })).toBe(
      "noWriteAccess"
    );
  });

  it("reads a full disk or a missing write access from the OS error text (#7882)", () => {
    // The agent relays the OS's fixed strerror text, uncoded (like setup's
    // transfer_failure_kind).
    expect(
      agentUpdateFailureKind({
        code: "remote_error",
        message:
          "Remote agent error: Failed to apply update: No space left on device (os error 28)",
      })
    ).toBe("diskFull");
    expect(
      agentUpdateFailureKind({
        code: "remote_error",
        message: "Remote agent error: Failed to apply update: Permission denied (os error 13)",
      })
    ).toBe("noWriteAccess");
    expect(agentUpdateFailureKind(new Error("write failed: Disk quota exceeded"))).toBe("diskFull");
  });

  it("never reads a refusal from the message text", () => {
    expect(
      agentUpdateFailureKind({ code: "remote_error", message: "Update signature rejected: bad" })
    ).toBe("failed");
    expect(agentUpdateFailureKind(new Error("Update signature rejected"))).toBe("failed");
    expect(agentUpdateFailureKind("boom")).toBe("failed");
  });
});

describe("describeAgentUpdateFailure (#7126)", () => {
  it.each(AGENT_UPDATE_FAILURE_KINDS)(
    "gives %s a title of its meaning, one sentence and one next step",
    (kind) => {
      const copy = describeAgentUpdateFailure(kind, CTX);
      // docs/copy-style.md "Error toasts": the title says what did not happen;
      // an info outcome (#8244) says what is so, never "Couldn't …".
      if (agentUpdateOutcomeMeaning(kind) === "failure") expect(copy.title).toMatch(/^Couldn't /);
      else expect(copy.title).not.toMatch(/^Couldn't /);
      expect(copy.title).not.toMatch(/^(Failed to|Could not)/);
      expect(copy.summary).toMatch(/\.$/);
      expect(copy.nextStep).toMatch(/\.$/);
      // No raw agent phrasing or jargon.
      const text = `${copy.title} ${copy.summary} ${copy.nextStep}`;
      expect(text).not.toMatch(/swap|disconnect|token|policy|Remote agent error/i);
    }
  );

  it("keeps a refused signature distinct and never offers to retry it", () => {
    const copy = describeAgentUpdateFailure("signature", CTX);
    expect(copy.title).toBe("Couldn't verify the update for “prod-box”");
    expect(copy.summary).toContain("signature");
    expect(copy.summary).toContain("Nothing was changed.");
    expect(copy.retryable).toBe(false);
    for (const kind of AGENT_UPDATE_FAILURE_KINDS.filter((k) => k !== "signature")) {
      expect(describeAgentUpdateFailure(kind, CTX).title).not.toBe(copy.title);
    }
  });

  it("offers Retry only for an unexplained failure", () => {
    expect(
      AGENT_UPDATE_FAILURE_KINDS.filter((k) => describeAgentUpdateFailure(k, CTX).retryable)
    ).toEqual(["failed"]);
  });

  it("never offers a reconnect, which changes none of the refusals (#7882)", () => {
    for (const kind of AGENT_UPDATE_FAILURE_KINDS) {
      expect(describeAgentUpdateFailure(kind, CTX).nextStep).not.toMatch(/reconnect/i);
    }
  });

  it("says a refused downgrade needs nothing, naming both versions (#7882)", () => {
    const copy = describeAgentUpdateFailure("downgrade", {
      agentName: "x",
      currentVersion: "0.7.0",
      targetVersion: "0.6.0",
    });
    expect(copy.summary).toBe("The agent runs v0.7.0, newer than v0.6.0.");
    expect(copy.nextStep).toBe("Nothing to do.");
    expect(describeAgentUpdateFailure("downgrade", { agentName: "x" }).summary).toBe(
      "The agent is newer than this update."
    );
    // Versions that do not show a downgrade (a stale offer) are left out.
    expect(
      describeAgentUpdateFailure("downgrade", {
        agentName: "x",
        currentVersion: "0.5.0",
        targetVersion: "0.6.0",
      }).summary
    ).toBe("The agent is newer than this update.");
    expect(
      describeAgentUpdateFailure("downgrade", {
        agentName: "x",
        currentVersion: "0.10.0",
        targetVersion: "0.9.1",
      }).summary
    ).toBe("The agent runs v0.10.0, newer than v0.9.1.");
  });

  it("says a missing permission is fixed by setting the agent up again (#7882)", () => {
    const copy = describeAgentUpdateFailure("unauthorized", CTX);
    expect(copy.summary).toBe("termiHub isn't allowed to update this agent over this connection.");
    expect(copy.nextStep).toBe("Set the agent up again from this termiHub.");
  });

  it("never says 'Try again' for a full disk (#7882)", () => {
    const copy = describeAgentUpdateFailure("diskFull", CTX);
    expect(copy.summary).toBe("The host's disk is full.");
    expect(copy.nextStep).toBe("Free some space on the host, then update again.");
    expect(copy.nextStep).not.toMatch(/^Try again/);
    expect(copy.retryable).toBe(false);
  });

  it("points a missing write access at an install path the user owns (#7882)", () => {
    const copy = describeAgentUpdateFailure("noWriteAccess", CTX);
    expect(copy.summary).toBe("termiHub can't write to the agent's install folder on the host.");
    expect(copy.nextStep).toContain("Set the agent up again");
    expect(copy.nextStep).toContain("~/.local/bin/termihub-agent");
    expect(copy.retryable).toBe(false);
  });

  it("makes the agent's log reachable where the next step reads it (#7882)", () => {
    // A connected agent's logs are in the diagnostics bundle (#4519).
    expect(describeAgentUpdateFailure("versionMismatch", CTX).nextStep).toBe(
      "Export diagnostics to read the agent's log, or set the agent up again."
    );
    // A rolled-back version is refused: it names the strip's button first (#8259).
    expect(describeAgentUpdateFailure("rolledBack", CTX).nextStep).toBe(
      "Set the agent up again, or export diagnostics to read its log."
    );
    // An agent that does not start cannot send its log: name where it is.
    expect(describeAgentUpdateFailure("notStarting", CTX).nextStep).toBe(
      "Read its log in ~/.config/termihub-agent/logs on the host, or set the agent up again."
    );
  });

  it("names both versions when the update installed another version (#7668)", () => {
    expect(
      describeAgentUpdateFailure("versionMismatch", {
        agentName: "x",
        installedVersion: "0.2.9",
        expectedVersion: "0.3.0",
      }).summary
    ).toBe("The agent now reports v0.2.9 instead of v0.3.0.");
    expect(describeAgentUpdateFailure("versionMismatch", { agentName: "x" }).summary).toBe(
      "The agent now reports a different version than the update installs."
    );
  });

  it("names the version that runs again after a rollback", () => {
    expect(describeAgentUpdateFailure("rolledBack", CTX).summary).toBe(
      "The new version did not start; v0.3.0 is running again."
    );
    expect(describeAgentUpdateFailure("rolledBack", { agentName: "x" }).summary).toBe(
      "The new version did not start; the previous version is running again."
    );
  });

  it("uses the reason for an unexplained failure, as one sentence", () => {
    expect(
      describeAgentUpdateFailure("failed", { agentName: "x", reason: "Disk full." }).summary
    ).toBe("Disk full.");
    expect(
      describeAgentUpdateFailure("failed", {
        agentName: "x",
        reason: "Remote agent error: Failed to apply update: no space left on device",
      }).summary
    ).toBe("No space left on device.");
    expect(describeAgentUpdateFailure("failed", { agentName: "x" }).summary).toBe(
      "The update did not finish."
    );
  });
});

// #9169: the refused strip under the agent's row says it, with Set up agent…;
// while it shows on screen, no toast repeats it.
describe("reportAgentUpdateFailure while the refused strip shows (#9169)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    surface.showing = false;
  });

  it("raises the refusal quiet under its id, Set up agent… kept, while the strip shows (#9498)", () => {
    surface.showing = true;
    const onSetupAgent = vi.fn();
    reportAgentUpdateFailure("signature", CTX, {
      testId: "t",
      id: "progress",
      agentId: "a",
      onSetupAgent,
    });
    expect(toastMocks.failure).toHaveBeenCalledTimes(1);
    const raised = toastMocks.failure.mock.calls[0][0];
    expect(raised).toMatchObject({ id: "progress", quiet: true });
    expect(raised.action.onClick).toBe(onSetupAgent);
  });

  it("raises an info outcome quiet too while the strip shows (#9498)", () => {
    surface.showing = true;
    reportAgentUpdateFailure("downgrade", CTX, { testId: "t", id: "progress", agentId: "a" });
    expect(toastMocks.info).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ id: "progress", quiet: true })
    );
  });

  it("raises the toast while the strip is off screen", () => {
    reportAgentUpdateFailure("signature", CTX, { testId: "t", agentId: "a" });
    expect(toastMocks.failure).toHaveBeenCalledTimes(1);
    expect(toastMocks.failure.mock.calls[0][0].quiet).toBe(false);
  });
});

describe("reportAgentUpdateFailure (#7882)", () => {
  beforeEach(() => {
    toastMocks.failure.mockClear();
    toastMocks.info.mockClear();
    useDiagnosticsDialogStore.setState({ exportOpen: false, onExportDone: null });
  });

  it.each(["rolledBack", "versionMismatch"] as const)(
    "offers Export diagnostics after %s, opening the export",
    (kind) => {
      reportAgentUpdateFailure(kind, CTX, { testId: "t" });
      const raised = toastMocks.failure.mock.calls[0][0];
      expect(raised.retry).toBeUndefined();
      expect(raised.action.label).toBe("Export diagnostics…");
      expect(raised.action.testId).toBe("t-diagnostics");
      raised.action.onClick();
      expect(useDiagnosticsDialogStore.getState().exportOpen).toBe(true);
    }
  );

  it("offers no action a refusal cannot use", () => {
    for (const kind of ["signature", "unauthorized", "diskFull", "notStarting"]) {
      toastMocks.failure.mockClear();
      reportAgentUpdateFailure(kind as never, CTX, { testId: "t", onRetry: () => {} });
      const raised = toastMocks.failure.mock.calls[0][0];
      expect(raised.retry).toBeUndefined();
      expect(raised.action).toBeUndefined();
    }
  });

  it.each([
    "signature",
    "unauthorized",
    "noWriteAccess",
    "rolledBack",
    "notStarting",
    "versionMismatch",
  ] as const)("offers Set up agent… after %s, the next step it names (#8521)", (kind) => {
    const onSetupAgent = vi.fn();
    reportAgentUpdateFailure(kind, CTX, { testId: "t", onRetry: () => {}, onSetupAgent });
    const raised = toastMocks.failure.mock.calls[0][0];
    expect(raised.retry).toBeUndefined();
    // The strip's own label: one action, one name.
    expect(raised.action.label).toBe("Set up agent…");
    expect(raised.action.testId).toBe("t-setup");
    raised.action.onClick();
    expect(onSetupAgent).toHaveBeenCalledTimes(1);
    // The log, where its next step reads it, is the link (#9110): never the
    // decline slot, which is for a real decline.
    expect(raised.cancel).toBeUndefined();
    if (kind === "rolledBack" || kind === "versionMismatch") {
      expect(raised.link.testId).toBe("t-diagnostics");
    } else {
      expect(raised.link).toBeUndefined();
    }
    // The reason names setting the agent up again, which the button does.
    expect(raised.reason).toMatch(/set the agent up again/i);
  });

  it("offers Set up agent… only where setting up again is the next step (#8521)", () => {
    expect(AGENT_UPDATE_FAILURE_KINDS.filter(offersSetup)).toEqual([
      "signature",
      "unauthorized",
      "noWriteAccess",
      "rolledBack",
      "notStarting",
      "versionMismatch",
    ]);
    for (const kind of ["diskFull", "failed"] as const) {
      toastMocks.failure.mockClear();
      reportAgentUpdateFailure(kind, CTX, { testId: "t", onSetupAgent: () => {} });
      expect(toastMocks.failure.mock.calls[0][0].action).toBeUndefined();
    }
  });

  it("names the outcomes that updating again would repeat (#8521)", () => {
    expect(AGENT_UPDATE_FAILURE_KINDS.filter(updateAgainRepeats)).toEqual([
      "signature",
      "downgrade",
      "unauthorized",
      "noWriteAccess",
      "rolledBack",
      "notStarting",
      "versionMismatch",
    ]);
  });

  it("offers Retry for an unexplained failure", () => {
    const onRetry = vi.fn();
    reportAgentUpdateFailure("failed", { agentName: "x" }, { testId: "t", onRetry });
    expect(toastMocks.failure.mock.calls[0][0].retry).toBe(onRetry);
  });
});

describe("one meaning per outcome (#8244)", () => {
  it("pins each kind's meaning", () => {
    expect(
      Object.fromEntries(AGENT_UPDATE_FAILURE_KINDS.map((k) => [k, agentUpdateOutcomeMeaning(k)]))
    ).toEqual({
      signature: "failure",
      downgrade: "info",
      unauthorized: "failure",
      noWriteAccess: "failure",
      diskFull: "failure",
      rolledBack: "failure",
      notStarting: "failure",
      versionMismatch: "failure",
      failed: "failure",
    });
  });

  it("draws a failure as the app's red octagon and info as the info toast's glyph", () => {
    expect(AGENT_UPDATE_MEANING_LOOK.failure).toEqual({
      Icon: MEANING_ICONS.failure,
      toneClass: MEANING_TONE_CLASS.failure,
    });
    expect(AGENT_UPDATE_MEANING_LOOK.info.Icon).toBe(Info);
    // No outcome draws the warning triangle: the strip once did for a refusal.
    expect(Object.values(AGENT_UPDATE_MEANING_LOOK).map((l) => l.Icon)).not.toContain(
      MEANING_ICONS.warning
    );
  });

  it.each(AGENT_UPDATE_FAILURE_KINDS)("raises %s as a toast of its meaning", (kind) => {
    toastMocks.failure.mockClear();
    toastMocks.info.mockClear();
    reportAgentUpdateFailure(kind, CTX, { testId: "t", onRetry: () => {} });
    const failure = agentUpdateOutcomeMeaning(kind) === "failure";
    expect(toastMocks.failure).toHaveBeenCalledTimes(failure ? 1 : 0);
    expect(toastMocks.info).toHaveBeenCalledTimes(failure ? 0 : 1);
    const title = failure
      ? toastMocks.failure.mock.calls[0][0].title
      : toastMocks.info.mock.calls[0][0];
    // Only a failure says "Couldn't …".
    expect(title.startsWith("Couldn't")).toBe(failure);
  });

  it("tells a downgrade there is nothing to do, in a neutral notice", () => {
    toastMocks.info.mockClear();
    reportAgentUpdateFailure(
      "downgrade",
      { agentName: "prod-box", currentVersion: "0.7.0", targetVersion: "0.6.0" },
      { testId: "t", id: "progress", onRetry: () => {} }
    );
    expect(toastMocks.info).toHaveBeenCalledWith("No update needed on prod-box", {
      id: "progress",
      description: "The agent runs v0.7.0, newer than v0.6.0. Nothing to do.",
      testId: "t-downgrade",
      quiet: false,
    });
  });
});

describe("refused strip (#7882)", () => {
  it("keeps the strip's offer only where updating again can work", () => {
    expect(AGENT_UPDATE_FAILURE_KINDS.filter(isRefusedKind)).toEqual([
      "signature",
      "downgrade",
      "unauthorized",
      "noWriteAccess",
      "rolledBack",
    ]);
  });

  it("names the refused version and why", () => {
    expect(describeRefusedUpdate("signature", { version: "0.6.0" })).toEqual({
      title: "v0.6.0 was refused: signature check failed",
      note: "Set the agent up again from this termiHub to install a verified copy.",
      action: "setup",
    });
    expect(describeRefusedUpdate("unauthorized", { version: "0.6.0" })).toEqual({
      title: "v0.6.0 was refused: not allowed",
      note: "Set the agent up again from this termiHub.",
      action: "setup",
    });
    expect(describeRefusedUpdate("noWriteAccess", { version: "0.6.0" }).action).toBe("setup");
    expect(describeRefusedUpdate("rolledBack", { version: "0.6.0" })).toEqual({
      title: "v0.6.0 did not start",
      note: "The previous version runs again. Set the agent up again, or export diagnostics to read its log.",
      action: "setup",
    });
  });

  it("offers only Dismiss for a downgrade, naming both versions", () => {
    expect(
      describeRefusedUpdate("downgrade", { version: "0.6.0", currentVersion: "0.7.0" })
    ).toEqual({
      title: "v0.6.0 was not installed",
      note: "The agent runs v0.7.0, newer than v0.6.0. Nothing to do.",
      action: "dismiss",
    });
    expect(describeRefusedUpdate("downgrade", { version: "0.6.0" }).note).toBe(
      "The agent is newer than this update. Nothing to do."
    );
  });
});

describe("one next step per refusal (#8259)", () => {
  const refused = AGENT_UPDATE_FAILURE_KINDS.filter(isRefusedKind);

  it.each(refused)("names the same next step in the %s toast and strip", (kind) => {
    const ctx = { ...CTX, currentVersion: "0.7.0", targetVersion: "0.6.0" };
    const toastCopy = describeAgentUpdateFailure(kind, ctx);
    const strip = describeRefusedUpdate(kind, { version: "0.6.0", currentVersion: "0.7.0" });
    // The strip's note ends with the toast's next step, word for word.
    expect(strip.note.endsWith(toastCopy.nextStep)).toBe(true);
    // A strip that offers setup says to set the agent up again, in both places.
    if (strip.action === "setup") expect(toastCopy.nextStep).toMatch(/^Set the agent up again/);
  });

  it.each(refused)("shows the whole %s next step, never cut by the toast's cap", (kind) => {
    const longName = "Raspberry Pi in the lab behind the office firewall, rack 3, shelf 2";
    const ctx = { agentName: longName, restoredVersion: "10.20.30-rc.1" };
    const copy = describeAgentUpdateFailure(kind, ctx);
    expect(`${copy.summary} ${copy.nextStep}`.length).toBeLessThanOrEqual(FAILURE_REASON_MAX);
  });

  // #9169: neither the strip nor the toast has a "Report a problem…" button,
  // so no next step tells the user to report it.
  it.each(refused)("names no report action the %s strip and toast lack", (kind) => {
    const ctx = { ...CTX, currentVersion: "0.7.0", targetVersion: "0.6.0" };
    const toastCopy = describeAgentUpdateFailure(kind, ctx);
    const strip = describeRefusedUpdate(kind, { version: "0.6.0", currentVersion: "0.7.0" });
    expect(`${toastCopy.summary} ${toastCopy.nextStep}`).not.toMatch(/\breport\b/i);
    expect(strip.note).not.toMatch(/\breport\b/i);
  });

  it("never tells a refused signature not to retry while the strip offers setup", () => {
    const toastCopy = describeAgentUpdateFailure("signature", CTX);
    expect(toastCopy.nextStep).toBe(
      "Set the agent up again from this termiHub to install a verified copy."
    );
    expect(toastCopy.nextStep).not.toMatch(/don't retry/i);
    expect(toastCopy.retryable).toBe(false);
    expect(describeRefusedUpdate("signature", { version: "0.6.0" }).action).toBe("setup");
  });
});
