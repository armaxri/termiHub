/**
 * #7909: one wording for every saved-item delete, from the i18n catalog. The
 * failure titles follow the error toast rule (#6903): "Couldn't <verb> <thing>".
 */
import { describe, it, expect } from "vitest";
import {
  alreadyDeletedMessage,
  countedNouns,
  deletedManyMessage,
  deletedMessage,
  deleteFailedManyTitle,
  deleteFailedTitle,
  deleteMessage,
  deleteTitle,
  deleteTitleMany,
  type DeleteEntity,
  type DeleteNoun,
} from "./deleteWording";

const NOUNS: DeleteNoun[] = [
  "connection",
  "folder",
  "automation",
  "schedule",
  "workspace",
  "tunnel",
  "fileServer",
  "monitor",
  "credential",
  "agent",
];
const ENTITIES: DeleteEntity[] = [...NOUNS, "historyEntry"];

describe("delete wording (#7909)", () => {
  it("names the item in curly quotes in the title and the Undo toast", () => {
    expect(deleteTitle("fileServer", "Share")).toBe("Delete file server “Share”?");
    expect(deletedMessage("automation", "Deploy")).toBe("Deleted automation “Deploy”");
    expect(deletedMessage("historyEntry", "ssh a")).toBe("Removed “ssh a” from history");
    expect(deleteTitleMany("connection", 3)).toBe("Delete 3 connections?");
    expect(deletedManyMessage("connection", 3)).toBe("Deleted 3 connections");
  });

  it("says what goes with the item, then whether it can be undone", () => {
    expect(deleteMessage(["Its 2 connections will move.", null, ""], true)).toBe(
      "Its 2 connections will move. You can undo it right after."
    );
    expect(deleteMessage([], false)).toBe("This cannot be undone.");
  });

  it("words every failure title as Couldn't <verb> <thing>", () => {
    for (const entity of ENTITIES) {
      expect(deleteFailedTitle(entity, "X")).toMatch(/^Couldn't (delete|remove) /);
      expect(alreadyDeletedMessage(entity, "X")).toMatch(/^“X” was already (deleted|removed)/);
      for (const text of [deleteFailedTitle(entity, "X"), alreadyDeletedMessage(entity, "X")]) {
        expect(text).not.toContain("{");
        expect(text).not.toContain('"');
      }
    }
    for (const noun of NOUNS) {
      expect(deleteTitle(noun, "X")).not.toContain("{");
      expect(deleteFailedManyTitle(noun, 2)).toMatch(/^Couldn't delete 2 /);
    }
  });

  it("counts what a bulk delete's toasts name (#9698)", () => {
    expect(countedNouns("tunnel", 3)).toBe("3 tunnels");
    expect(countedNouns("fileServer", 2)).toBe("2 file servers");
  });
});
