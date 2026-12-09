import { describe, it, expect } from "vitest";
import {
  fromDisplayPath,
  getBasename,
  isRootDir,
  joinPath,
  normalizeDirPath,
  parentDir,
  toDisplayPath,
} from "./paths";

describe("getBasename", () => {
  it.each([
    // POSIX
    ["/a", "a"],
    ["/home/u/file.txt", "file.txt"],
    ["relative/name.txt", "name.txt"],
    ["name.txt", "name.txt"],
    // Windows backslash and forward slash
    ["C:\\a\\b.txt", "b.txt"],
    ["C:/b.txt", "b.txt"],
    ["C:\\Users\\me\\terminal.txt", "terminal.txt"],
    ["C:\\mixed/sep\\c.log", "c.log"],
    // UNC
    ["\\\\server\\share\\dir\\f.txt", "f.txt"],
    ["//server/share/f.txt", "f.txt"],
    // Trailing separators
    ["/a/b/", "b"],
    ["/a/b//", "b"],
    ["C:\\a\\dir\\", "dir"],
    // Roots and empty have no name segment: returned unchanged
    ["/", "/"],
    ["C:\\", "C:\\"],
    ["C:/", "C:/"],
    ["\\\\server\\share", "\\\\server\\share"],
    ["", ""],
  ])("getBasename(%j) → %j", (path, expected) => {
    expect(getBasename(path)).toBe(expected);
  });
});

describe("normalizeDirPath", () => {
  it.each([
    ["/", "/"],
    ["//", "/"],
    ["/a/b/", "/a/b"],
    ["/a/b//", "/a/b"],
    ["C:\\Users\\", "C:/Users"],
    ["C:\\", "C:/"],
    ["C:", "C:/"],
    ["C:/", "C:/"],
    ["\\\\server\\share\\", "//server/share"],
    ["", ""],
  ])("normalizeDirPath(%j) → %j", (path, expected) => {
    expect(normalizeDirPath(path)).toBe(expected);
  });
});

describe("parentDir", () => {
  it.each([
    // POSIX
    ["/a", "/"],
    ["/home/u/a.txt", "/home/u"],
    ["/a/b/c", "/a/b"],
    ["/", "/"],
    // Windows backslash and forward slash: a top-level entry's parent is the
    // drive root, never a bare `C:` (the drive's current directory)
    ["C:\\a\\b.txt", "C:/a"],
    ["C:\\Users\\a.txt", "C:/Users"],
    ["C:/b.txt", "C:/"],
    ["C:\\b.txt", "C:/"],
    ["C:\\", "C:/"],
    ["C:/", "C:/"],
    // UNC: the share root is a fixed point
    ["\\\\server\\share\\dir\\f.txt", "//server/share/dir"],
    ["\\\\server\\share\\f.txt", "//server/share"],
    ["//server/share", "//server/share"],
    // Trailing separators are ignored
    ["/a/b/", "/a"],
    ["C:\\a\\dir\\", "C:/a"],
    // A bare name has no directory component
    ["name.txt", "/"],
  ])("parentDir(%j) → %j", (path, expected) => {
    expect(parentDir(path)).toBe(expected);
  });
});

describe("isRootDir (#6396)", () => {
  it.each(["/", "//", "C:/", "C:", "C:\\", "d:\\\\", "//server/share", "\\\\server\\share"])(
    "%j is a root",
    (path) => expect(isRootDir(path)).toBe(true)
  );
  it.each(["/a", "C:/Users", "//server/share/dir", "name", ""])("%j is not a root", (path) =>
    expect(isRootDir(path)).toBe(false)
  );
});

describe("joinPath", () => {
  it.each([
    ["/", "a", "/a"],
    ["", "a", "/a"],
    ["/home/u", "a", "/home/u/a"],
    ["/home/u/", "a", "/home/u/a"],
    ["C:/", "a", "C:/a"],
    ["C:\\", "a", "C:/a"],
    ["C:", "a", "C:/a"],
    ["C:\\Users\\me", "a.txt", "C:/Users/me/a.txt"],
    ["\\\\server\\share", "a", "//server/share/a"],
    ["\\\\server\\share\\", "a", "//server/share/a"],
  ])("joinPath(%j, %j) → %j", (dir, name, expected) => {
    expect(joinPath(dir, name)).toBe(expected);
  });

  it("round-trips with parentDir and getBasename", () => {
    for (const p of ["/a/b/c.txt", "C:/Users/me/x.log", "//server/share/d/e"]) {
      expect(joinPath(parentDir(p), getBasename(p))).toBe(p);
    }
  });
});

describe("toDisplayPath (#7186)", () => {
  it.each([
    ["C:/Users/me/report.txt", "C:\\Users\\me\\report.txt"],
    ["C:/", "C:\\"],
    ["C:", "C:\\"],
    ["d:/data", "d:\\data"],
    ["C:\\already\\native", "C:\\already\\native"],
    ["//wsl$/Ubuntu/home/me", "\\\\wsl$\\Ubuntu\\home\\me"],
    ["//wsl.localhost/Ubuntu", "\\\\wsl.localhost\\Ubuntu"],
    ["//server/share", "\\\\server\\share"],
  ])("shows the local Windows path %s as %s", (path, shown) => {
    expect(toDisplayPath(path, "windows")).toBe(shown);
  });

  it.each(["/home/me", "/", "~", "relative/dir", "C:name", ""])(
    "leaves the non-drive, non-UNC path %s unchanged on Windows",
    (path) => {
      expect(toDisplayPath(path, "windows")).toBe(path);
    }
  );

  it("leaves a remote path unchanged on a Windows client", () => {
    expect(toDisplayPath("/home/me/report.txt", "windows", "remote")).toBe("/home/me/report.txt");
    // Even a drive-shaped path from a remote Windows server stays verbatim.
    expect(toDisplayPath("C:/Users/me", "windows", "remote")).toBe("C:/Users/me");
  });

  it.each(["macos", "linux"] as const)("leaves every path unchanged on %s", (platform) => {
    expect(toDisplayPath("/Users/me", platform)).toBe("/Users/me");
    expect(toDisplayPath("C:/Users/me", platform)).toBe("C:/Users/me");
    expect(toDisplayPath("//server/share", platform)).toBe("//server/share");
  });
});

describe("fromDisplayPath (#7186)", () => {
  it.each([
    ["C:\\Users\\me", "C:/Users/me"],
    ["C:/Users/me", "C:/Users/me"],
    ["C:\\Users/mixed\\dir", "C:/Users/mixed/dir"],
    ["\\\\wsl$\\Ubuntu\\home", "//wsl$/Ubuntu/home"],
    ["//wsl$/Ubuntu/home", "//wsl$/Ubuntu/home"],
    ["C:\\", "C:/"],
  ])("reads the typed local Windows path %s as %s", (input, internal) => {
    expect(fromDisplayPath(input, "windows")).toBe(internal);
  });

  it("keeps a backslash in a POSIX or remote path (a legal name character)", () => {
    expect(fromDisplayPath("/home/me/a\\b", "windows")).toBe("/home/me/a\\b");
    expect(fromDisplayPath("C:\\x", "windows", "remote")).toBe("C:\\x");
    expect(fromDisplayPath("C:\\x", "linux")).toBe("C:\\x");
  });

  it.each(["C:/Users/me/report.txt", "C:/", "//wsl$/Ubuntu/home/me", "//server/share", "/home/me"])(
    "round-trips the internal path %s",
    (path) => {
      expect(fromDisplayPath(toDisplayPath(path, "windows"), "windows")).toBe(path);
      expect(normalizeDirPath(toDisplayPath(path, "windows"))).toBe(normalizeDirPath(path));
    }
  );
});
