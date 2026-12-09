import { describe, it, expect } from "vitest";
import {
  generatedPassphraseFor,
  generatedPassphraseNote,
  generatedPassphraseToStore,
} from "./generatedKeyPassphrase";

// A test value only, never a real secret.
const HELD = { keyPath: "/home/u/.ssh/id_new", passphrase: "test-only-passphrase" };
const KEY_AUTH = { authMethod: "key", keyPath: "/home/u/.ssh/id_new" };

describe("generatedPassphraseFor (#7075)", () => {
  it("returns the passphrase while the form signs in with that key", () => {
    expect(generatedPassphraseFor(HELD, KEY_AUTH)).toBe(HELD.passphrase);
  });

  it("returns nothing once the key path changed", () => {
    expect(generatedPassphraseFor(HELD, { ...KEY_AUTH, keyPath: "/home/u/.ssh/id_other" })).toBe(
      undefined
    );
  });

  it("returns nothing for another auth method or a shared credential", () => {
    expect(generatedPassphraseFor(HELD, { ...KEY_AUTH, authMethod: "password" })).toBe(undefined);
    expect(generatedPassphraseFor(HELD, { ...KEY_AUTH, credentialRef: "cred-1" })).toBe(undefined);
  });

  it("returns nothing when no key was generated", () => {
    expect(generatedPassphraseFor(null, KEY_AUTH)).toBe(undefined);
  });
});

describe("generatedPassphraseToStore (#7075, #6963)", () => {
  it("stores it only while Save credentials is on", () => {
    expect(generatedPassphraseToStore(HELD, { ...KEY_AUTH, savePassword: true })).toBe(
      HELD.passphrase
    );
    expect(generatedPassphraseToStore(HELD, { ...KEY_AUTH, savePassword: false })).toBe(undefined);
    expect(generatedPassphraseToStore(HELD, KEY_AUTH)).toBe(undefined);
  });
});

describe("generatedPassphraseNote", () => {
  it("says which happens to the passphrase", () => {
    expect(generatedPassphraseNote(true)).toContain("saved with this connection");
    expect(generatedPassphraseNote(false)).toContain("not saved");
  });
});
