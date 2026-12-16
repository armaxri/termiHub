import { describe, it, expect } from "vitest";
import { hostKeyChanges } from "./hostKeyChanges";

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

  it("says keys of a different type are on record, naming both types (#7768)", () => {
    const previous_keys = [{ key_type: "ssh-rsa", fingerprint: "SHA256:a" }];
    expect(hostKeyChanges({ ...base, previous_keys, other_key_type: true })).toEqual([
      "Keys of a different type are already known for this host: ssh-rsa.",
      "The server now presents an ssh-ed25519 key, which is not on record.",
    ]);
  });

  it("lists every recorded type once for a host known under several (#7768)", () => {
    const previous_keys = [
      { key_type: "ssh-rsa", fingerprint: "SHA256:a" },
      { key_type: "ecdsa-sha2-nistp256", fingerprint: "SHA256:b" },
      { key_type: "ssh-rsa", fingerprint: "SHA256:c" },
      { key_type: null, fingerprint: "SHA256:d" },
    ];
    expect(hostKeyChanges({ ...base, previous_keys, other_key_type: true })[0]).toBe(
      "Keys of a different type are already known for this host: ssh-rsa, ecdsa-sha2-nistp256."
    );
  });

  it("still says it without a recorded type (#7768)", () => {
    expect(hostKeyChanges({ ...base, previous_keys: null, other_key_type: true })).toEqual([
      "Keys of a different type are already known for this host.",
      "The server now presents an ssh-ed25519 key, which is not on record.",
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
