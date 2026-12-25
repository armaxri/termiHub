import { describe, it, expect } from "vitest";
import {
  confirmSecretLabel,
  newSecretLabel,
  secretMismatchText,
  showSecretMismatch,
  validateNewSecret,
} from "./newSecretRules";
import { ratePassphrase } from "./passphraseStrength";

describe("newSecretRules (#8645)", () => {
  it("builds the one label pair", () => {
    expect(newSecretLabel("backup passphrase")).toBe("New backup passphrase");
    expect(confirmSecretLabel("backup passphrase")).toBe("Confirm backup passphrase");
  });

  it("has one mismatch wording per kind", () => {
    expect(secretMismatchText("password")).toBe("Passwords do not match.");
    expect(secretMismatchText("passphrase")).toBe("Passphrases do not match.");
  });

  it("shows a mismatch only once the confirmation stops being a prefix", () => {
    expect(showSecretMismatch("abcdef", "")).toBe(false);
    expect(showSecretMismatch("abcdef", "abc")).toBe(false);
    expect(showSecretMismatch("abcdef", "abd")).toBe(true);
    expect(showSecretMismatch("abc", "abcd")).toBe(true);
  });

  it("validates required, match, then length", () => {
    const rules = { kind: "password", min: 8 } as const;
    expect(validateNewSecret("", "", rules)).toBe("Enter a password.");
    expect(validateNewSecret("abcdefgh", "abcdefgx", rules)).toBe("Passwords do not match.");
    expect(validateNewSecret("abc", "abc", rules)).toBe(
      "The password must be at least 8 characters."
    );
    expect(validateNewSecret("abcdefgh", "abcdefgh", rules)).toBeNull();
  });

  it("lets an optional secret stay empty", () => {
    expect(validateNewSecret("", "left over", { kind: "passphrase", optional: true })).toBeNull();
    expect(validateNewSecret("a", "b", { kind: "passphrase", optional: true })).toBe(
      "Passphrases do not match."
    );
  });

  it("counts an emoji as one character, as the backend does", () => {
    expect(validateNewSecret("🔑".repeat(8), "🔑".repeat(8), { kind: "password", min: 8 })).toBe(
      null
    );
  });
});

describe("ratePassphrase claim matches enforcement (#8645)", () => {
  it("names the enforced minimum below it", () => {
    const r = ratePassphrase("short");
    expect(r.strength).toBe("tooShort");
    expect(r.hint).toBe("7 more characters needed (at least 12).");
  });

  it("claims no minimum when none is enforced", () => {
    for (const value of ["a", "abcdefgh", "Ab1!xyz"]) {
      const r = ratePassphrase(value, 0);
      expect(r.strength).not.toBe("tooShort");
      expect(r.hint).not.toMatch(/at least/);
    }
  });
});
