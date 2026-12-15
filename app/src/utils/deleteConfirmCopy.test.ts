import { describe, expect, it } from "vitest";
import { deleteConfirmCopy, listEntryNames } from "./deleteConfirmCopy";

const file = (name: string) => ({ name, isDirectory: false });
const folder = (name: string) => ({ name, isDirectory: true });

describe("deleteConfirmCopy", () => {
  it("names a single file and says it cannot be undone", () => {
    expect(deleteConfirmCopy([file("notes.md")])).toEqual({
      title: "Delete “notes.md”?",
      message: "This cannot be undone.",
    });
  });

  it("says a single folder goes with everything in it", () => {
    expect(deleteConfirmCopy([folder("logs")])).toEqual({
      title: "Delete “logs”?",
      message: "The folder is deleted with everything in it. This cannot be undone.",
    });
  });

  it("counts several items and lists their names", () => {
    expect(deleteConfirmCopy([file("a.txt"), file("b.txt")])).toEqual({
      title: "Delete 2 items?",
      message: "a.txt and b.txt. This cannot be undone.",
    });
  });

  it("warns about folders in a multi-item delete", () => {
    const copy = deleteConfirmCopy([folder("logs"), file("notes.md"), file("x"), file("y")]);
    expect(copy.title).toBe("Delete 4 items?");
    expect(copy.message).toBe(
      "logs, notes.md and 2 more. Folders are deleted with everything in them. " +
        "This cannot be undone."
    );
  });

  it("names a remote host in the title", () => {
    expect(deleteConfirmCopy([folder("logs")], "alice@db (SFTP)").title).toBe(
      "Delete “logs” on alice@db (SFTP)?"
    );
    expect(deleteConfirmCopy([file("a"), file("b")], "alice@db (SFTP)").title).toBe(
      "Delete 2 items on alice@db (SFTP)?"
    );
  });

  it("never says directory", () => {
    const copy = deleteConfirmCopy([folder("logs")], "host");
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
