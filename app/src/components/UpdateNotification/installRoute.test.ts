import { describe, expect, it } from "vitest";
import type { UpdateInfo } from "@/types/connection";
import type { ReleasePageReason } from "@/types/generated/ReleasePageReason";
import { DATA_KEPT, inAppInstallRuledOut, manualInstallHint } from "./installRoute";

const STABLE: UpdateInfo = {
  available: true,
  latestVersion: "99.0.0",
  releaseUrl: "https://example.com/releases/v99.0.0",
  releaseNotes: "- New",
  isSecurity: false,
  channel: "stable",
  outcome: "updateAvailable",
  installMethod: "releasePage",
};

const hint = (reason?: ReleasePageReason, info: Partial<UpdateInfo> = {}) =>
  manualInstallHint({ ...STABLE, ...info, releasePageReason: reason });

describe("manualInstallHint (#7040)", () => {
  it("says why a build without an updater key installs by hand, and what to do", () => {
    expect(hint("noUpdaterKey")).toBe(
      "This build isn't signed for in-app updates, so it can't install them itself. Download v99.0.0 and install it over this one. Your connections and settings are kept."
    );
  });

  it("names the package manager for a .deb/.rpm install", () => {
    expect(hint("packageManager")).toMatch(/^termiHub was installed from a \.deb or \.rpm package/);
    expect(hint("packageManager")).toContain("v99.0.0 package");
  });

  it("tells a portable copy to keep its data folder", () => {
    expect(hint("portable")).toMatch(/^This portable copy can't update itself\./);
    expect(hint("portable")).toContain("keeping the data folder next to it");
  });

  it("names the isolated profile", () => {
    expect(hint("isolatedInstance")).toMatch(/^This instance runs on an isolated profile/);
  });

  it("speaks of the newer build, not a version, for a develop build", () => {
    expect(hint("notStableChannel", { channel: "develop", latestVersion: "0e3504c" })).toBe(
      "Develop builds don't install updates themselves. Download the newer build and install it over this one. Your connections and settings are kept."
    );
  });

  it("falls back to the generic reason when the backend names none (an `unavailable` refusal)", () => {
    expect(hint(undefined)).toBe(
      "This build can't install updates itself. Download v99.0.0 and install it over this one. Your connections and settings are kept."
    );
    expect(hint("unsupportedInstall")).toBe(hint(undefined));
  });

  it("always says what happens to the user's data", () => {
    const reasons: (ReleasePageReason | undefined)[] = [
      "notStableChannel",
      "noUpdaterKey",
      "packageManager",
      "isolatedInstance",
      "unsupportedInstall",
      undefined,
    ];
    for (const reason of reasons) expect(hint(reason)).toContain(DATA_KEPT);
    expect(hint("portable")).toContain("your connections and settings are in there");
  });
});

describe("inAppInstallRuledOut (#6898, #7040)", () => {
  it("rules out installing in place after a refused signature or an `unavailable` refusal", () => {
    expect(inAppInstallRuledOut({ kind: "signature", version: "1.0.0" }, "1.0.0")).toBe(true);
    expect(inAppInstallRuledOut({ kind: "unavailable", version: "1.0.0" }, "1.0.0")).toBe(true);
  });

  it("leaves a retryable failure, another version's failure, or none alone", () => {
    expect(inAppInstallRuledOut({ kind: "network", version: "1.0.0" }, "1.0.0")).toBe(false);
    expect(inAppInstallRuledOut({ kind: "timeout", version: "1.0.0" }, "1.0.0")).toBe(false);
    expect(inAppInstallRuledOut({ kind: "signature", version: "0.9.0" }, "1.0.0")).toBe(false);
    expect(inAppInstallRuledOut(null, "1.0.0")).toBe(false);
  });
});
