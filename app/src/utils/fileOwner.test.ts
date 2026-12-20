import { describe, it, expect } from "vitest";
import { describeOwner, parseOwnerField } from "./fileOwner";

describe("parseOwnerField (#8318)", () => {
  it("keeps a blank side unchanged", () => {
    expect(parseOwnerField("  ", "user", true)).toEqual({ value: null, error: null });
  });

  it("reads digits as an id, up to 32 bits", () => {
    expect(parseOwnerField(" 1001 ", "user", false)).toEqual({ value: 1001, error: null });
    expect(parseOwnerField("4294967295", "group", false).value).toBe(4294967295);
    expect(parseOwnerField("4294967296", "group", false).error).toBe(
      "A group ID is at most 4294967295."
    );
  });

  it("reads other text as a name only where names resolve", () => {
    expect(parseOwnerField("www-data", "user", true)).toEqual({ value: "www-data", error: null });
    expect(parseOwnerField("machine$", "user", true).value).toBe("machine$");
    expect(parseOwnerField("www-data", "user", false).error).toBe("Type the numeric user ID.");
  });

  it("refuses text that can't be a name", () => {
    for (const bad of ["-rf", "a b", "a:b", "a/b"]) {
      expect(parseOwnerField(bad, "group", true).error).toBe("Type a group name or a numeric ID.");
    }
  });
});

describe("describeOwner (#8318)", () => {
  it("names both sides with their ids", () => {
    expect(describeOwner({ uid: 0, gid: 0, user: "root", group: "wheel" })).toBe(
      "Now: root (0) / wheel (0)"
    );
  });

  it("falls back to the id, or unknown, per side", () => {
    expect(describeOwner({ uid: 1001, gid: null, user: null, group: null })).toBe(
      "Now: 1001 / unknown"
    );
  });

  it("says when nothing is known", () => {
    expect(describeOwner(undefined)).toBe("The current owner isn't known.");
    expect(describeOwner({ uid: null, gid: null, user: null, group: null })).toBe(
      "The current owner isn't known."
    );
  });
});
