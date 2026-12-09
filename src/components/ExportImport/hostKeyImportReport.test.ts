import { describe, it, expect, beforeEach, vi } from "vitest";
import { toast } from "@/components/ui";
import { reportHostKeyImportFailed, reportHostKeys } from "./hostKeyImportReport";

describe("reportHostKeys (#7197)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(toast, "success").mockReturnValue("id");
    vi.spyOn(toast, "failure").mockReturnValue("id");
  });

  it("counts one trusted key in the singular", () => {
    reportHostKeys({ imported: 1, alreadyTrusted: 0, skipped: [] }, "PuTTY");
    expect(toast.success).toHaveBeenCalledWith("Trusted 1 SSH host key from PuTTY.");
    expect(toast.failure).not.toHaveBeenCalled();
  });

  it("counts several trusted keys in the plural", () => {
    reportHostKeys({ imported: 3, alreadyTrusted: 0, skipped: [] }, "MobaXterm");
    expect(toast.success).toHaveBeenCalledWith("Trusted 3 SSH host keys from MobaXterm.");
  });

  it("reports one skipped key as a failure in the singular, with its reason", () => {
    reportHostKeys(
      { imported: 0, alreadyTrusted: 0, skipped: ["rsa2@22:web1: fingerprint changed"] },
      "PuTTY"
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.failure).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't import 1 host key",
        reason: "rsa2@22:web1 (fingerprint changed)",
        details: undefined,
      })
    );
  });

  it("reports several skipped keys in the plural, each with its reason behind Details", () => {
    const skipped = ["k1: invalid", "k2: conflict", "k3: invalid", "k4: invalid"];
    reportHostKeys({ imported: 2, alreadyTrusted: 0, skipped }, "MobaXterm");
    expect(toast.success).toHaveBeenCalledWith("Trusted 2 SSH host keys from MobaXterm.");
    expect(toast.failure).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't import 4 host keys",
        reason: "k1, k2, k3 and 1 more",
        details: ["k1: invalid", "k2: conflict", "k3: invalid", "k4: invalid"],
      })
    );
  });

  it("reports a host-key import that failed as a whole as a failure", () => {
    reportHostKeyImportFailed(new Error("registry locked"), "PuTTY");
    expect(toast.failure).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't import the PuTTY host keys",
        reason: "registry locked",
      })
    );
  });
});
