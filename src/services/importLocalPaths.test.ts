import { describe, it, expect } from "vitest";
import type { MobaxtermSession } from "@/types/connection";
import {
  applyLocatedKeyFiles,
  commonKeyFolder,
  missingKeyFiles,
  missingLocalNote,
  replaceSessions,
  sessionsMissingKeys,
} from "./importLocalPaths";

function row(
  key: string,
  settings: Record<string, unknown>,
  missing: MobaxtermSession["missingLocal"]
): MobaxtermSession {
  return {
    key,
    name: key,
    folderPath: [],
    sessionType: "SSH",
    target: "",
    connectionType: "ssh",
    settings,
    notes: [],
    missingLocal: missing,
  };
}

describe("importLocalPaths (#7196)", () => {
  it("words a note for each kind", () => {
    expect(missingLocalNote({ kind: "keyFile", setting: "/keyPath", path: "C:\\k\\a.ppk" })).toBe(
      "Key file C:\\k\\a.ppk isn't on this computer. Copy it here, then set the key path after import."
    );
    expect(missingLocalNote({ kind: "serialPort", setting: "/port", path: "COM3" })).toContain(
      "Serial port COM3"
    );
    expect(
      missingLocalNote({ kind: "startFolder", setting: "/startingDirectory", path: "D:\\p" })
    ).toContain("Start folder D:\\p");
  });

  it("collects distinct missing key files and counts the sessions", () => {
    const sessions = [
      row("a", {}, [{ kind: "keyFile", setting: "/keyPath", path: "C:\\k\\a" }]),
      row("b", {}, [
        { kind: "keyFile", setting: "/keyPath", path: "C:\\k\\a" },
        { kind: "keyFile", setting: "/proxyJump/0/keyPath", path: "C:\\k\\b" },
      ]),
      row("c", {}, [{ kind: "serialPort", setting: "/port", path: "COM1" }]),
      row("d", {}, undefined),
    ];
    expect(missingKeyFiles(sessions)).toEqual(["C:\\k\\a", "C:\\k\\b"]);
    expect(sessionsMissingKeys(sessions)).toBe(2);
  });

  it("finds the one folder the keys share, from any OS", () => {
    expect(commonKeyFolder(["C:\\k\\a", "C:\\k\\b"])).toBe("C:\\k");
    expect(commonKeyFolder(["/old/a", "/old/b"])).toBe("/old");
    expect(commonKeyFolder(["C:\\k\\a", "/old/b"])).toBeNull();
    expect(commonKeyFolder(["a.ppk"])).toBeNull();
  });

  it("re-points located keys, nested hops included, and keeps the rest", () => {
    const sessions = [
      row(
        "a",
        {
          keyPath: "C:\\k\\a",
          proxyJump: [{ host: "j", keyPath: "C:\\k\\b" }],
        },
        [
          { kind: "keyFile", setting: "/keyPath", path: "C:\\k\\a" },
          { kind: "keyFile", setting: "/proxyJump/0/keyPath", path: "C:\\k\\b" },
        ]
      ),
      row("b", { keyPath: "C:\\k\\c" }, [
        { kind: "keyFile", setting: "/keyPath", path: "C:\\k\\c" },
      ]),
    ];
    const changed = applyLocatedKeyFiles(sessions, [{ original: "C:\\k\\b", found: "/here/b" }]);
    expect(changed).toHaveLength(1);
    expect(changed[0].settings).toEqual({
      keyPath: "C:\\k\\a",
      proxyJump: [{ host: "j", keyPath: "/here/b" }],
    });
    expect(changed[0].missingLocal).toEqual([
      { kind: "keyFile", setting: "/keyPath", path: "C:\\k\\a" },
    ]);
    // The input is not mutated.
    expect((sessions[0].settings?.proxyJump as Array<{ keyPath: string }>)[0].keyPath).toBe(
      "C:\\k\\b"
    );

    const merged = replaceSessions(sessions, changed);
    expect(merged[0]).toBe(changed[0]);
    expect(merged[1]).toBe(sessions[1]);
  });
});
