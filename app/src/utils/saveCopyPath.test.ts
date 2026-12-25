import { describe, it, expect } from "vitest";
import { copyFileName, suggestedSaveCopyPath } from "./saveCopyPath";

describe("copyFileName", () => {
  it("puts the copy marker before the extension", () => {
    expect(copyFileName("report.txt")).toBe("report (copy).txt");
    expect(copyFileName("nginx.conf")).toBe("nginx (copy).conf");
  });

  it("appends the marker to a dotfile or an extension-less name", () => {
    expect(copyFileName(".bashrc")).toBe(".bashrc (copy)");
    expect(copyFileName("hosts")).toBe("hosts (copy)");
  });
});

describe("suggestedSaveCopyPath", () => {
  it("places a copy-named file in the remote home directory", () => {
    expect(suggestedSaveCopyPath("/etc/nginx/nginx.conf", "/home/alice")).toBe(
      "/home/alice/nginx (copy).conf"
    );
  });

  it("never defaults to the user's own file of the same name (#8662)", () => {
    // A copy of /etc/skel/.bashrc must not aim at ~/.bashrc.
    expect(suggestedSaveCopyPath("/etc/skel/.bashrc", "/home/alice")).toBe(
      "/home/alice/.bashrc (copy)"
    );
  });

  it("normalizes a trailing slash on the home directory", () => {
    expect(suggestedSaveCopyPath("/etc/hosts", "/home/alice/")).toBe("/home/alice/hosts (copy)");
  });

  it("handles the root directory as home without doubling the slash", () => {
    expect(suggestedSaveCopyPath("/etc/hosts", "/")).toBe("/hosts (copy)");
  });

  it("falls back to a copy next to the original when home is unknown", () => {
    const expected = "/etc/nginx/nginx (copy).conf";
    expect(suggestedSaveCopyPath("/etc/nginx/nginx.conf")).toBe(expected);
    expect(suggestedSaveCopyPath("/etc/nginx/nginx.conf", null)).toBe(expected);
    expect(suggestedSaveCopyPath("/etc/nginx/nginx.conf", "")).toBe(expected);
    expect(suggestedSaveCopyPath("/etc/nginx/nginx.conf", "   ")).toBe(expected);
  });

  it("never returns the original path, even for a file in home", () => {
    expect(suggestedSaveCopyPath("/home/alice/notes.txt", "/home/alice")).toBe(
      "/home/alice/notes (copy).txt"
    );
    expect(suggestedSaveCopyPath("/etc/nginx/nginx.conf")).not.toBe("/etc/nginx/nginx.conf");
  });
});
