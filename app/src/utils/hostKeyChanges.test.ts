import { describe, it, expect } from "vitest";
import {
  certificateChanges,
  hostKeyChanges,
  knownHostsHoldsOldKey,
  knownHostsRemoveCommand,
} from "./hostKeyChanges";

const base = { changed: true, key_type: "ssh-ed25519" };

describe("hostKeyChanges (#5862)", () => {
  it("says nothing on first contact", () => {
    expect(hostKeyChanges({ ...base, changed: false, previous_keys: null })).toEqual([]);
  });

  it("names the different fingerprint even without a recorded prior", () => {
    expect(hostKeyChanges({ ...base, previous_keys: null })).toEqual([
      "The fingerprint is different from the key trusted before.",
    ]);
  });

  it("says the key type is unchanged", () => {
    const previous_keys = [{ key_type: "ssh-ed25519", fingerprint: "SHA256:a" }];
    expect(hostKeyChanges({ ...base, previous_keys })).toEqual([
      "The fingerprint is different from the key trusted before.",
      "The key type is the same (ssh-ed25519).",
    ]);
  });

  it("names a key type change", () => {
    const previous_keys = [{ key_type: "ssh-rsa", fingerprint: "SHA256:a" }];
    expect(hostKeyChanges({ ...base, previous_keys })[1]).toBe(
      "The key type changed from ssh-rsa to ssh-ed25519."
    );
  });

  it("covers several priors and skips unknown types", () => {
    const previous_keys = [
      { key_type: null, fingerprint: "SHA256:a" },
      { key_type: "ssh-rsa", fingerprint: "SHA256:b" },
    ];
    expect(hostKeyChanges({ ...base, previous_keys })).toEqual([
      "The fingerprint matches none of the keys trusted before.",
      "The key type changed from ssh-rsa to ssh-ed25519.",
    ]);
    expect(
      hostKeyChanges({ ...base, previous_keys: [{ key_type: null, fingerprint: "SHA256:a" }] })
    ).toHaveLength(1);
  });

  it("names only the presented type; the fingerprint labels name the recorded ones (#7860)", () => {
    const previous_keys = [
      { key_type: "ssh-rsa", fingerprint: "SHA256:a" },
      { key_type: "ecdsa-sha2-nistp256", fingerprint: "SHA256:b" },
      { key_type: null, fingerprint: "SHA256:d" },
    ];
    const lines = hostKeyChanges({ ...base, previous_keys, other_key_type: true });
    expect(lines).toEqual(["The server now presents ssh-ed25519."]);
    expect(lines.join(" ")).not.toContain("ssh-rsa");
    expect(lines.join(" ")).not.toContain("Recorded");
  });

  it("names only the presented type without a recorded type (#7768, #7819)", () => {
    // The dialog's lead already says keys of a different type are known.
    expect(hostKeyChanges({ ...base, previous_keys: null, other_key_type: true })).toEqual([
      "The server now presents ssh-ed25519.",
    ]);
  });

  it("says a remembered key is contradicted by known_hosts (#7755)", () => {
    const previous_keys = [
      { key_type: null, fingerprint: "SHA256:k1", source: "termihub" as const },
      { key_type: "ssh-rsa", fingerprint: "SHA256:k2", source: "knownHosts" as const },
    ];
    expect(hostKeyChanges({ ...base, fingerprint: "SHA256:k1", previous_keys })).toEqual([
      "termiHub remembers this key, but ~/.ssh/known_hosts records a different key for this host.",
      "The key type changed from ssh-rsa to ssh-ed25519.",
    ]);
  });

  it("keeps the remembered-key wording when known_hosts has only other types (#7755, #7768)", () => {
    const previous_keys = [
      { key_type: null, fingerprint: "SHA256:k1", source: "termihub" as const },
      { key_type: "ssh-rsa", fingerprint: "SHA256:k2", source: "knownHosts" as const },
    ];
    expect(
      hostKeyChanges({ ...base, fingerprint: "SHA256:k1", previous_keys, other_key_type: true })
    ).toEqual([
      "termiHub remembers this key, but ~/.ssh/known_hosts records a different key for this host.",
      "The key type changed from ssh-rsa to ssh-ed25519.",
    ]);
  });
});

describe("knownHostsHoldsOldKey (#7819)", () => {
  const key = (source?: "termihub" | "knownHosts" | "both") => ({
    key_type: "ssh-rsa",
    fingerprint: "SHA256:a",
    source,
  });

  it("is false on first contact", () => {
    expect(knownHostsHoldsOldKey({ changed: false, previous_keys: [key("knownHosts")] })).toBe(
      false
    );
  });

  it("is false when only termiHub remembers the old key", () => {
    expect(knownHostsHoldsOldKey({ changed: true, previous_keys: [key("termihub")] })).toBe(false);
    expect(knownHostsHoldsOldKey({ changed: true, previous_keys: [key()] })).toBe(false);
    expect(knownHostsHoldsOldKey({ changed: true, previous_keys: null })).toBe(false);
  });

  it("is true for a known_hosts or both-sourced key", () => {
    expect(knownHostsHoldsOldKey({ changed: true, previous_keys: [key("knownHosts")] })).toBe(true);
    expect(knownHostsHoldsOldKey({ changed: true, previous_keys: [key("both")] })).toBe(true);
    expect(
      knownHostsHoldsOldKey({ changed: true, previous_keys: [key("termihub"), key("knownHosts")] })
    ).toBe(true);
  });

  it("is true for a host known_hosts records only under other types", () => {
    expect(
      knownHostsHoldsOldKey({ changed: true, previous_keys: null, other_key_type: true })
    ).toBe(true);
  });
});

describe("knownHostsRemoveCommand (#7819)", () => {
  it("names the bare host on port 22", () => {
    expect(knownHostsRemoveCommand("prod.example", 22)).toBe("ssh-keygen -R prod.example");
    expect(knownHostsRemoveCommand("10.0.0.5", 22)).toBe("ssh-keygen -R 10.0.0.5");
  });

  it("uses the quoted [host]:port form on another port", () => {
    expect(knownHostsRemoveCommand("prod.example", 2222)).toBe(
      "ssh-keygen -R '[prod.example]:2222'"
    );
    expect(knownHostsRemoveCommand("::1", 2222)).toBe("ssh-keygen -R '[::1]:2222'");
  });

  it("quotes a host a shell would expand", () => {
    expect(knownHostsRemoveCommand("a b", 22)).toBe("ssh-keygen -R 'a b'");
    expect(knownHostsRemoveCommand("it's", 22)).toBe("ssh-keygen -R 'it'\\''s'");
  });
});

describe("certificateChanges (#10125)", () => {
  const fingerprint = "sha256:AA:BB";

  it("says nothing on first contact", () => {
    expect(certificateChanges({ changed: false, fingerprint })).toEqual([]);
  });

  it("names the different fingerprint, with or without a recorded prior", () => {
    const line = "The fingerprint is different from the certificate trusted before.";
    expect(certificateChanges({ changed: true, fingerprint })).toEqual([line]);
    expect(
      certificateChanges({ changed: true, fingerprint, previous_fingerprints: ["sha256:CC"] })
    ).toEqual([line]);
  });

  it("says it matches none when several certificates were trusted before", () => {
    expect(
      certificateChanges({
        changed: true,
        fingerprint,
        previous_fingerprints: ["sha256:CC", "sha256:DD"],
      })
    ).toEqual(["The fingerprint matches none of the certificates trusted before."]);
  });
});
