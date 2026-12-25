import { describe, expect, it, vi } from "vitest";
import { deleteConfirmCopy, listEntryNames } from "./deleteConfirmCopy";

const file = (name: string) => ({ name, isDirectory: false });
const folder = (name: string) => ({ name, isDirectory: true });

describe("deleteConfirmCopy", () => {
  // The tests run with a non-Windows user agent: the Trash is "Trash".
  it("names a single local file, says it is permanent and skips the Trash", () => {
    expect(deleteConfirmCopy([file("notes.md")])).toEqual({
      title: "Permanently delete “notes.md”?",
      message: "It skips the Trash, so this cannot be undone.",
    });
  });

  it("says a single folder goes with everything in it", () => {
    expect(deleteConfirmCopy([folder("logs")])).toEqual({
      title: "Permanently delete “logs”?",
      message:
        "The folder is deleted with everything in it. It skips the Trash, so this cannot be undone.",
    });
  });

  it("counts several items and lists their names", () => {
    expect(deleteConfirmCopy([file("a.txt"), file("b.txt")])).toEqual({
      title: "Permanently delete 2 items?",
      message: "a.txt and b.txt. They skip the Trash, so this cannot be undone.",
    });
  });

  it("warns about folders in a multi-item delete", () => {
    const copy = deleteConfirmCopy([folder("logs"), file("notes.md"), file("x"), file("y")]);
    expect(copy.title).toBe("Permanently delete 4 items?");
    expect(copy.message).toBe(
      "logs, notes.md and 2 more. Folders are deleted with everything in them. " +
        "They skip the Trash, so this cannot be undone."
    );
  });

  it("names a remote host in the title and says it has no Trash", () => {
    const host = "alice@db (SFTP)";
    expect(deleteConfirmCopy([folder("logs")], { host })).toEqual({
      title: "Permanently delete “logs” on alice@db (SFTP)?",
      message:
        "The folder is deleted with everything in it. " +
        "alice@db (SFTP) has no Trash, so this cannot be undone.",
    });
    expect(deleteConfirmCopy([file("a"), file("b")], { host }).title).toBe(
      "Permanently delete 2 items on alice@db (SFTP)?"
    );
  });

  it("says first why the Trash could not take the files", () => {
    const copy = deleteConfirmCopy([file("a.txt")], {
      reason: "The Trash isn't available here (no trash on this volume)",
    });
    expect(copy.message).toBe(
      "The Trash isn't available here (no trash on this volume). " +
        "It skips the Trash, so this cannot be undone."
    );
  });

  it("calls it the Recycle Bin on Windows", () => {
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
    try {
      expect(deleteConfirmCopy([file("a.txt")]).message).toBe(
        "It skips the Recycle Bin, so this cannot be undone."
      );
    } finally {
      ua.mockRestore();
    }
  });

  it("never says directory", () => {
    const copy = deleteConfirmCopy([folder("logs")], { host: "host" });
    expect(`${copy.title} ${copy.message}`).not.toMatch(/director/i);
  });
});

describe("listEntryNames", () => {
  it("lists up to three names in full", () => {
    expect(listEntryNames([file("a")])).toBe("a");
    expect(listEntryNames([file("a"), file("b"), file("c")])).toBe("a, b and c");
  });

  it("cuts a longer list to two names and a count", () => {
    expect(listEntryNames([file("a"), file("b"), file("c"), file("d")])).toBe("a, b and 2 more");
  });
});
