import { describe, it, expect } from "vitest";
import type { AppUpdateErrorKind } from "@/types/generated/AppUpdateErrorKind";
import { FAILURE_REASON_MAX } from "@/components/ui/Toast/failureReason";
import { describeAppUpdateError, toAppUpdateError } from "./appUpdateError";

const ALL_KINDS: AppUpdateErrorKind[] = [
  "unavailable",
  "network",
  "timeout",
  "manifest",
  "signature",
  "versionMismatch",
  "install",
  "restart",
];

describe("toAppUpdateError (#6898)", () => {
  it("reads the backend's typed rejection", () => {
    expect(
      toAppUpdateError({ kind: "signature", message: "Invalid signature" }, "network")
    ).toEqual({ kind: "signature", message: "Invalid signature" });
  });

  it("falls back for a plain string or an Error", () => {
    expect(toAppUpdateError("reset", "network")).toEqual({ kind: "network", message: "reset" });
    expect(toAppUpdateError(new Error("boom"), "install")).toEqual({
      kind: "install",
      message: "boom",
    });
  });

  it("does not trust an unknown kind", () => {
    expect(toAppUpdateError({ kind: "installAnyway", message: "x" }, "network").kind).toBe(
      "network"
    );
  });
});

describe("describeAppUpdateError (#6898)", () => {
  it.each(ALL_KINDS)("gives %s one sentence, one next step and a title", (kind) => {
    const copy = describeAppUpdateError(kind);
    expect(copy.title).not.toBe("");
    expect(copy.summary).toMatch(/\.$/);
    expect(copy.nextStep).toMatch(/[.”]$/);
    // No raw updater phrasing leaks into the copy.
    expect(`${copy.summary} ${copy.nextStep}`).not.toMatch(/download failed/i);
  });

  it("offers Retry only for a dropped or stalled download", () => {
    expect(ALL_KINDS.filter((k) => describeAppUpdateError(k).retryable)).toEqual([
      "network",
      "timeout",
    ]);
  });

  it("says a stalled update stopped, installed nothing, and can be retried (#7670)", () => {
    const copy = describeAppUpdateError("timeout");
    expect(copy.summary).toBe(
      "The update server stopped responding, so the download was stopped. Nothing was installed."
    );
    expect(copy.retryable).toBe(true);
  });

  it("reads a backend timeout rejection as a timeout (#7670)", () => {
    expect(
      toAppUpdateError({ kind: "timeout", message: "operation timed out" }, "network")
    ).toEqual({ kind: "timeout", message: "operation timed out" });
  });

  it("says plainly that a refused signature installed nothing and points to the downloads page", () => {
    const copy = describeAppUpdateError("signature");
    expect(copy.title).toBe("Couldn't verify the update");
    expect(copy.summary).toBe(
      "The downloaded update failed its signature check and was discarded. Nothing was installed."
    );
    expect(copy.nextStep).toBe("Use “Open downloads page”, and report this if it happens again.");
    expect(copy.retryable).toBe(false);
    expect(`${copy.summary} ${copy.nextStep}`).not.toMatch(/anyway|connection/i);
  });

  // The error toast rule (docs/copy-style.md, #6903): the toast guard cannot read
  // these titles at the `toast.failure` call, so this test checks them (#6972).
  it.each(ALL_KINDS.filter((k) => k !== "restart"))(
    "titles a %s failure as “Couldn't <verb> <thing>” (#6972)",
    (kind) => {
      expect(describeAppUpdateError(kind).title).toMatch(/^Couldn't [a-z]+ \S/);
    }
  );

  it("titles a failed restart with the step that finishes the update", () => {
    expect(describeAppUpdateError("restart").title).toBe("Restart termiHub to finish");
  });

  it.each(ALL_KINDS)("fits the %s summary and next step on one failure toast line", (kind) => {
    const { summary, nextStep } = describeAppUpdateError(kind);
    expect(`${summary} ${nextStep}`.length).toBeLessThanOrEqual(FAILURE_REASON_MAX);
  });
});
