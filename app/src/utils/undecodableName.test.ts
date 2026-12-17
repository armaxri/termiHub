import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FileEntry } from "@/types/connection";

const ui = vi.hoisted(() => ({ toast: { failure: vi.fn() } }));
vi.mock("@/components/ui", () => ui);

import {
  entryAddress,
  isRawAddressed,
  isUndecodableEntry,
  currentFolderTextPathUnavailable,
  refuseUndecodable,
  suggestValidName,
  undecodableAllows,
  undecodableBlocks,
  undecodableNameExplanation,
} from "./undecodableName";
import { encodeBytes, rawAddress } from "./rawPath";

function entry(name: string, undecodableName?: boolean, rawPath?: string): FileEntry {
  return {
    name,
    path: `/d/${name}`,
    isDirectory: false,
    size: 1,
    modified: "",
    permissions: null,
    writable: null,
    undecodableName,
    rawPath,
  };
}

/** `caf\xE9.txt` with its raw path, as a local listing sends it (#7824). */
const RAW = "L2QvY2Fm6S50eHQ";

beforeEach(() => vi.clearAllMocks());

/** Entries whose name is not valid UTF-8 (#7735). */
describe("undecodableName", () => {
  it("reads only the backend's flag, never the U+FFFD in a name", () => {
    expect(isUndecodableEntry(entry("caf�.txt", true))).toBe(true);
    expect(isUndecodableEntry(entry("caf�.txt"))).toBe(false);
    expect(isUndecodableEntry(entry("plain.txt", false))).toBe(false);
  });

  it("keeps only Copy name enabled", () => {
    expect(undecodableAllows("copyName")).toBe(true);
    for (const action of ["open", "edit", "download", "copy", "cut", "rename", "delete"]) {
      expect(undecodableAllows(action)).toBe(false);
    }
  });

  it("lets a selection without a flagged entry through silently", () => {
    expect(refuseUndecodable([entry("a.txt"), entry("b.txt")], "delete")).toBe(false);
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("refuses one flagged entry with its name and the reason", () => {
    expect(refuseUndecodable([entry("caf�.txt", true)], "rename")).toBe(true);
    expect(ui.toast.failure).toHaveBeenCalledWith({
      title: "Can't act on “caf�.txt”",
      reason: expect.stringContaining("Rename it in a terminal first"),
    });
  });

  it("refuses the whole selection when several are flagged", () => {
    const picked = [entry("a�", true), entry("ok.txt"), entry("b�", true)];
    expect(refuseUndecodable(picked, "delete")).toBe(true);
    expect(ui.toast.failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Can't act on 2 of the selected items" })
    );
  });

  it("acts on an entry with a raw path by it, except to hand its path on as text (#7842)", () => {
    const flagged = entry("caf�.txt", true, RAW);
    const allowed = [
      "open",
      "edit",
      "download",
      "copy",
      "cut",
      "moveTo",
      "copyTo",
      "rename",
      "delete",
      "permissions",
      "owner",
      "copyName",
    ];
    for (const action of allowed) {
      expect(undecodableBlocks(flagged, action), action).toBe(false);
      expect(refuseUndecodable([flagged], action)).toBe(false);
    }
    for (const action of ["copyPath", "vscode", "openInExplorer", "share", "symlink"]) {
      expect(undecodableBlocks(flagged, action), action).toBe(true);
    }
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("treats a child of a raw folder like a raw entry, though its own name decodes", () => {
    const child = { ...entry("notes.txt"), path: `\u0000raw:${RAW}` };
    expect(isRawAddressed(child)).toBe(true);
    expect(undecodableBlocks(child, "edit")).toBe(false);
    expect(undecodableBlocks(child, "copyPath")).toBe(true);
    expect(refuseUndecodable([child], "vscode")).toBe(true);
    expect(ui.toast.failure).toHaveBeenCalledWith(
      expect.objectContaining({ reason: expect.stringContaining("above this item") })
    );
    expect(undecodableBlocks(entry("plain.txt"), "copyPath")).toBe(false);
  });

  it("keeps every action but Copy name disabled without a raw path (SFTP, older agents)", () => {
    const flagged = entry("caf�.txt", true);
    for (const action of ["download", "rename", "delete"]) {
      expect(undecodableBlocks(flagged, action)).toBe(true);
    }
    expect(undecodableBlocks(flagged, "copyName")).toBe(false);
  });

  it("downloads a folder by its raw address (#7842)", () => {
    const folder = { ...entry("d�", true, RAW), isDirectory: true };
    expect(undecodableAllows("download", folder)).toBe(true);
    expect(undecodableAllows("download")).toBe(false);
  });

  it("addresses an entry by its raw address, else by its path", () => {
    expect(entryAddress(entry("caf�.txt", true, RAW))).toBe(`\u0000raw:${RAW}`);
    expect(entryAddress(entry("plain.txt"))).toBe("/d/plain.txt");
  });

  it("never refuses Copy name", () => {
    expect(refuseUndecodable([entry("x�", true)], "copyName")).toBe(false);
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });
});

/** The raw address of `before` + the byte 0xFF + `after` (`/tmp/bad\xff/...`). */
function rawPathWithFF(before: string, after: string): string {
  const enc = new TextEncoder();
  return rawAddress(
    encodeBytes(new Uint8Array([...enc.encode(before), 0xff, ...enc.encode(after)]))
  );
}

/** The dead ends of a name that is not valid UTF-8 (#7868). */
describe("undecodableName — the way out (#7868)", () => {
  it("suggests a valid name: each run of U+FFFD becomes _, the replacements selected", () => {
    expect(suggestValidName("caf\uFFFD.txt")).toEqual({
      name: "caf_.txt",
      selectionStart: 3,
      selectionEnd: 4,
    });
    expect(suggestValidName("a\uFFFD\uFFFDb\uFFFD.txt")).toEqual({
      name: "a_b_.txt",
      selectionStart: 1,
      selectionEnd: 4,
    });
  });

  it("keeps a name without U+FFFD and selects its base name", () => {
    expect(suggestValidName("plain.txt")).toEqual({
      name: "plain.txt",
      selectionStart: 0,
      selectionEnd: 5,
    });
  });

  it("names the folder above an item that needs renaming", () => {
    const child = { ...entry("notes.txt"), path: rawPathWithFF("/tmp/bad", "/notes.txt") };
    const note = undecodableNameExplanation(child);
    expect(note).toContain("“bad\uFFFD”");
    expect(note).toContain("Rename “bad\uFFFD” to valid text");
  });

  it("names the first such folder above the current folder", () => {
    const note = currentFolderTextPathUnavailable(rawPathWithFF("/tmp/bad", "/sub/deeper"));
    expect(note).toContain("“bad\uFFFD”");
    expect(note).toContain("Rename “bad\uFFFD” to valid text");
  });

  it("says the current folder itself is the one to rename", () => {
    const note = currentFolderTextPathUnavailable(rawPathWithFF("/tmp/bad", ""));
    expect(note).toContain("This folder's name “bad\uFFFD”");
    expect(note).toContain("Rename it to valid text");
  });
});
