/**
 * The rejection notices say why the prompt asks, once (#10237). The prompt's
 * description names who it is for and the Save box says what happens to the
 * saved secret, so the notice never repeats "it is kept" or "enter the
 * password".
 */
import { describe, it, expect } from "vitest";
import {
  savedSecretRejectedNotice,
  sharedSecretRejectedNotice,
  typedSecretRejectedNotice,
} from "./authRejectionNotice";

const ALL = [
  savedSecretRejectedNotice("password"),
  savedSecretRejectedNotice("key_passphrase"),
  savedSecretRejectedNotice("key_passphrase", "passphraseWrong"),
  typedSecretRejectedNotice("password"),
  typedSecretRejectedNotice("key_passphrase"),
  sharedSecretRejectedNotice(),
];

describe("rejection notices (#10237)", () => {
  it("say only why the prompt asks", () => {
    expect(savedSecretRejectedNotice("password")).toBe("The saved password was rejected.");
    expect(savedSecretRejectedNotice(undefined)).toBe("The saved password was rejected.");
    expect(savedSecretRejectedNotice("key_passphrase")).toBe("The saved passphrase was rejected.");
    expect(savedSecretRejectedNotice("key_passphrase", "passphraseWrong")).toBe(
      "The saved passphrase doesn't unlock the key."
    );
    expect(typedSecretRejectedNotice("password")).toBe("The password was rejected.");
    expect(typedSecretRejectedNotice("key_passphrase")).toBe(
      "The passphrase doesn't unlock the key."
    );
  });

  it("never repeat what the description, the Save box or the footer say", () => {
    for (const notice of ALL) {
      expect(notice).not.toMatch(/kept/i);
      expect(notice).not.toMatch(/enter (the|it)/i);
      expect(notice).not.toMatch(/re-enter/i);
    }
  });

  it("names the fix for a rejected shared credential, once", () => {
    expect(sharedSecretRejectedNotice()).toBe(
      "The shared credential was rejected. Rotate it in Settings ▸ Passwords."
    );
  });
});
