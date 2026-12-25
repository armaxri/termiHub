import { describe, it, expect } from "vitest";
import { hostKeyCheckCommand, hostKeyFileType } from "./hostKeyCheckCommand";

describe("hostKeyFileType (#8844)", () => {
  it.each([
    ["ssh-ed25519", "ed25519"],
    ["ssh-rsa", "rsa"],
    ["rsa-sha2-256", "rsa"],
    ["rsa-sha2-512", "rsa"],
    ["ecdsa-sha2-nistp256", "ecdsa"],
    ["ecdsa-sha2-nistp521", "ecdsa"],
    ["ssh-dss", "dsa"],
    ["ssh-ed25519-cert-v01@openssh.com", "ed25519"],
    [" SSH-ED25519 ", "ed25519"],
  ])("maps %s to %s", (keyType, expected) => {
    expect(hostKeyFileType(keyType)).toBe(expected);
  });

  it("has no file for a type OpenSSH keeps no host key for", () => {
    expect(hostKeyFileType("sk-ssh-ed25519@openssh.com")).toBeNull();
    expect(hostKeyFileType("")).toBeNull();
  });
});

describe("hostKeyCheckCommand (#8844)", () => {
  it("names the key type's file under /etc/ssh", () => {
    expect(hostKeyCheckCommand("ssh-ed25519")).toBe(
      "ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub"
    );
  });

  it("lists every host key when the type has no standard file", () => {
    expect(hostKeyCheckCommand("unknown-algo")).toBe(
      'for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done'
    );
  });
});
