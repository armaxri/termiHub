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
