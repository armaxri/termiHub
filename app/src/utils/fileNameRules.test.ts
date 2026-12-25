/** The shared file and folder name rules (#8803), aware of the target (#8836). */
import { describe, it, expect } from "vitest";
import { entryNameError, nameTargetFor } from "./fileNameRules";

describe("entryNameError", () => {
  const existing = ["a.txt", "docs"];

  it("accepts a fresh name and the entry's own name", () => {
    expect(entryNameError("b.txt", existing)).toBeNull();
    expect(entryNameError("a.txt", existing, { current: "a.txt" })).toBeNull();
  });

  it("rejects empty, dot, separator and clashing names", () => {
    expect(entryNameError("  ", existing)).toBe("Enter a name.");
    expect(entryNameError(".", existing)).toMatch(/not a valid name/);
    expect(entryNameError("..", existing)).toMatch(/not a valid name/);
    expect(entryNameError("a/b", existing)).toMatch(/cannot contain/);
    expect(entryNameError("a\\b", existing)).toMatch(/cannot contain/);
    expect(entryNameError("docs", existing, { current: "a.txt" })).toMatch(/already exists/);
    expect(entryNameError(" docs ", existing)).toBe("“docs” already exists here.");
  });

  describe("a Windows folder (#8836)", () => {
    const windows = { target: "windows" } as const;
    const invalid = 'A name on Windows cannot contain < > : " | ? or *.';
    const trailing = "A name on Windows cannot end with a dot or a space.";

    for (const ch of ["<", ">", ":", '"', "|", "?", "*"]) {
      it(`refuses ${ch} in a name`, () => {
        expect(entryNameError(`a${ch}b`, existing, windows)).toBe(invalid);
      });
    }

    it("refuses a name that ends with a dot", () => {
      expect(entryNameError("notes.", existing, windows)).toBe(trailing);
      expect(entryNameError("notes...", existing, windows)).toBe(trailing);
      expect(entryNameError("notes .", existing, windows)).toBe(trailing);
    });

    const devices = [
      "CON",
      "PRN",
      "AUX",
      "NUL",
      ..."123456789".split("").flatMap((d) => [`COM${d}`, `LPT${d}`]),
    ];
    for (const device of devices) {
      it(`refuses ${device} in any case, with or without an extension`, () => {
        for (const form of [
          device,
          device.toLowerCase(),
          device[0] + device.slice(1).toLowerCase(),
          `${device}.txt`,
          `${device.toLowerCase()}.tar.gz`,
        ]) {
          expect(entryNameError(form, existing, windows), form).toBe(
            `“${form}” is reserved by Windows. Choose another name.`
          );
        }
      });
    }

    it("accepts names that only contain a device name", () => {
      for (const name of ["CONSOLE", "con-notes.txt", "COM10", "LPT0x", "nullable", "my.CON"]) {
        expect(entryNameError(name, existing, windows), name).toBeNull();
      }
    });

    it("still applies the common rules first", () => {
      expect(entryNameError("a/b", existing, windows)).toMatch(/cannot contain \//);
      expect(entryNameError("docs", existing, windows)).toBe("“docs” already exists here.");
    });

    it("leaves a POSIX folder on the current rules", () => {
      for (const name of ["a:b", "a?b", "notes.", "CON", "nul.txt", "LPT1"]) {
        expect(entryNameError(name, existing), name).toBeNull();
        expect(entryNameError(name, existing, { target: "posix" }), name).toBeNull();
      }
    });
  });
});

describe("nameTargetFor (#8836)", () => {
  it("is windows only for a folder on this computer when it runs Windows", () => {
    expect(nameTargetFor(true, "windows")).toBe("windows");
    expect(nameTargetFor(false, "windows")).toBe("posix");
    expect(nameTargetFor(true, "macos")).toBe("posix");
    expect(nameTargetFor(true, "linux")).toBe("posix");
  });
});
