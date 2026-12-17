import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FileEntry } from "@/types/connection";

const ui = vi.hoisted(() => ({ toast: { failure: vi.fn() } }));
vi.mock("@/components/ui", () => ui);

import { isUndecodableEntry, refuseUndecodable, undecodableAllows } from "./undecodableName";

function entry(name: string, undecodableName?: boolean): FileEntry {
  return {
    name,
    path: `/d/${name}`,
    isDirectory: false,
    size: 1,
    modified: "",
    permissions: null,
    writable: null,
    undecodableName,
  };
}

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

  it("never refuses Copy name", () => {
    expect(refuseUndecodable([entry("x�", true)], "copyName")).toBe(false);
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });
});
