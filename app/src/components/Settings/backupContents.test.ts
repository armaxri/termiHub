import { describe, it, expect } from "vitest";
import {
  BACKUP_CONTENTS,
  BACKUP_MOVE_HINT,
  BACKUP_ROW_HINT,
  BACKUP_ROW_HINT_MAX_CHARS,
} from "./backupContents";

describe("one description of a backup's contents (#9433)", () => {
  it("names the plugins and host keys a backup holds", () => {
    expect(BACKUP_CONTENTS).toContain("plugins");
    expect(BACKUP_CONTENTS).toContain("host keys");
    expect(BACKUP_CONTENTS).toContain("saved passwords");
  });

  it("is the same phrase on Backup & restore and Import & migration", () => {
    expect(BACKUP_ROW_HINT).toContain(BACKUP_CONTENTS);
    expect(BACKUP_MOVE_HINT).toContain(BACKUP_CONTENTS);
  });

  it("keeps the Backup & restore row to one line", () => {
    expect(BACKUP_ROW_HINT.length).toBeLessThanOrEqual(BACKUP_ROW_HINT_MAX_CHARS);
    expect(BACKUP_ROW_HINT.split(". ")).toHaveLength(1);
  });
});
