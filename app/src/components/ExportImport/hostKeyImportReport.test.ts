import { describe, it, expect, beforeEach, vi } from "vitest";
import { toast } from "@/components/ui";
import { hostKeyName, reportHostKeyImportFailed, reportHostKeys } from "./hostKeyImportReport";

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
        reason: "RSA key of web1:22 (fingerprint changed)",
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

describe("hostKeyName (#9021)", () => {
  it("names a PuTTY registry id by host, port and key type", () => {
    expect(hostKeyName("ssh-ed25519@22:203.0.113.5")).toBe("ED25519 key of 203.0.113.5:22");
    expect(hostKeyName("rsa2@2222:web1.example.com")).toBe("RSA key of web1.example.com:2222");
    expect(hostKeyName("ecdsa-sha2-nistp256@22:db")).toBe("ECDSA P-256 key of db:22");
  });

  it("names a MobaXterm [SSH_Hostkeys] id the same way", () => {
    expect(hostKeyName("ssh-ed25519@2200:lab-gw")).toBe("ED25519 key of lab-gw:2200");
    expect(hostKeyName("ecdsa-sha2-nistp521@22:lab-gw")).toBe("ECDSA P-521 key of lab-gw:22");
  });

  it("brackets an IPv6 host so the port stays readable", () => {
    expect(hostKeyName("ssh-ed25519@22:2001:db8::1")).toBe("ED25519 key of [2001:db8::1]:22");
  });

  it("keeps an unknown key type as it is", () => {
    expect(hostKeyName("ssh-foo@22:web1")).toBe("ssh-foo key of web1:22");
  });

  it("returns an id that is not <keytype>@<port>:<host> unchanged", () => {
    expect(hostKeyName("garbage")).toBe("garbage");
    expect(hostKeyName("rsa2@x:web1")).toBe("rsa2@x:web1");
  });

  it("shows a skipped key's readable name in the failure toast", () => {
    vi.spyOn(toast, "failure").mockReturnValue("id");
    reportHostKeys(
      {
        imported: 0,
        alreadyTrusted: 0,
        skipped: ["ssh-ed25519@22:203.0.113.5: the fingerprint no longer matches the preview"],
      },
      "MobaXterm"
    );
    expect(toast.failure).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "ED25519 key of 203.0.113.5:22 (the fingerprint no longer matches the preview)",
      })
    );
  });
});
