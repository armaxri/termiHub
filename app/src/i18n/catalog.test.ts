import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { describe, it, expect } from "vitest";
import { t, tf, type MessageId } from "./catalog";

describe("tf", () => {
  it("substitutes named placeholders", () => {
    expect(tf("credentialSwitch.passwords.other", { count: 4 })).toBe("4 saved passwords");
    expect(tf("credentialSwitch.result.stopped.removed", { passwords: "1 saved password" })).toBe(
      "Stopped saving passwords. 1 saved password removed."
    );
  });

  it("leaves a placeholder visible when its parameter is missing", () => {
    expect(tf("credentialSwitch.progress.move", {})).toBe(t("credentialSwitch.progress.move"));
    expect(tf("credentialSwitch.progress.move", {})).toContain("{passwords}");
  });
});

/** Every message id, read off the catalog source's `"id": …` keys. */
function messageIds(): MessageId[] {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "catalog.ts"), "utf8");
  return [...source.matchAll(/^ {2}"([\w.-]+)":/gm)].map((m) => m[1] as MessageId);
}

describe("catalog copy quotes names with curly quotes (#8440)", () => {
  const ids = messageIds();

  it("finds the catalog's messages", () => {
    expect(ids.length).toBeGreaterThan(1000);
    for (const id of ids) expect(typeof t(id)).toBe("string");
  });

  it("uses no straight double quotes", () => {
    expect(ids.filter((id) => t(id).includes('"'))).toEqual([]);
  });

  it("does not quote a name with straight single quotes", () => {
    // An apostrophe (server's, users') is fine; 'name' as quotation marks is not.
    const singleQuoted = /(^|[\s(])'[^'\s][^']*'(?=[\s.,:;!?)]|$)/;
    expect(ids.filter((id) => singleQuoted.test(t(id)))).toEqual([]);
  });
});

describe("catalog copy names the store one way: saved passwords (#8647)", () => {
  /** The store's retired user-facing names (docs/copy-style.md, Glossary). */
  const RETIRED = [/\bcredential stor(e|es|age)\b/i, /\bvaults?\b/i];

  /**
   * Messages that must keep a retired name, each with why. Message ids, not
   * text, so a reworded exception has to be looked at again.
   */
  const ALLOWED: Partial<Record<MessageId, string>> = {
    "savedPasswords.olderExport.hint":
      "names Export vault, the menu item of older termiHub versions, so the user finds the file",
    "savedPasswords.olderExport.lead":
      "names Export vault, the menu item of older termiHub versions, so the user finds the file",
    "savedPasswords.olderExport.searchDescription":
      "names Export vault, the menu item of older termiHub versions, so a search for it finds the row",
  };

  const ids = messageIds();
  const usesRetired = (id: MessageId) => RETIRED.some((name) => name.test(t(id)));

  it("uses no retired name for the store", () => {
    expect(ids.filter((id) => !(id in ALLOWED) && usesRetired(id))).toEqual([]);
  });

  it("keeps each exception only while it still needs one", () => {
    for (const id of Object.keys(ALLOWED) as MessageId[]) {
      expect(ids).toContain(id);
      expect(usesRetired(id)).toBe(true);
    }
  });

  it("recognizes the retired names", () => {
    const flagged = (text: string) => RETIRED.some((name) => name.test(text));
    expect(flagged("Lock the credential store")).toBe(true);
    expect(flagged("Credential storage")).toBe(true);
    expect(flagged("your master-password vault")).toBe(true);
    expect(flagged("Unlock saved passwords")).toBe(false);
    expect(flagged("Windows Credential Manager")).toBe(false);
  });
});
