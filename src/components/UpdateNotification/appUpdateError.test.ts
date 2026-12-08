import { describe, it, expect } from "vitest";
import type { AppUpdateErrorKind } from "@/types/generated/AppUpdateErrorKind";
import { describeAppUpdateError, toAppUpdateError } from "./appUpdateError";

const ALL_KINDS: AppUpdateErrorKind[] = [
  "unavailable",
  "network",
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

  it("offers Retry only for a dropped download", () => {
    expect(ALL_KINDS.filter((k) => describeAppUpdateError(k).retryable)).toEqual(["network"]);
  });

  it("says plainly that a refused signature installed nothing and points to the downloads page", () => {
    const copy = describeAppUpdateError("signature");
    expect(copy.title).toBe("Update rejected");
    expect(copy.summary).toBe(
      "The downloaded update failed its signature check and was discarded. Nothing was installed."
    );
    expect(copy.nextStep).toBe("Use “Open downloads page”, and report this if it happens again.");
    expect(copy.retryable).toBe(false);
    expect(`${copy.summary} ${copy.nextStep}`).not.toMatch(/anyway|connection/i);
  });
});
