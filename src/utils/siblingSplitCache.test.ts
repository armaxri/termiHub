import { describe, expect, it } from "vitest";
import { splitNameAmongSiblings } from "./middleTruncation";
import { siblingSplitsFor, splitNameAmongSiblingsCached } from "./siblingSplitCache";

describe("siblingSplitsFor (#6585)", () => {
  const PROD = "Kubernetes exec for the Frankfurt production cluster";
  const STAGING = "Kubernetes exec for the Frankfurt staging cluster";

  it("splits a sibling list once and reuses it", () => {
    const names = [PROD, STAGING];
    const first = siblingSplitsFor(names);
    expect(siblingSplitsFor(names)).toBe(first);
    // Another tail length is its own split.
    expect(siblingSplitsFor(names, 4)).not.toBe(first);
    // An equal but new list is split anew.
    expect(siblingSplitsFor([PROD, STAGING])).not.toBe(first);
  });

  it("looks a name up with the per-row parts", () => {
    const names = [PROD, STAGING];
    expect(splitNameAmongSiblingsCached(PROD, names)).toEqual(splitNameAmongSiblings(PROD, names));
    expect(splitNameAmongSiblingsCached(PROD, names).tail).toBe("production cluster");
  });

  it("splits a name missing from the list against it", () => {
    const names = [STAGING, "Other"];
    expect(splitNameAmongSiblingsCached(PROD, names)).toEqual(splitNameAmongSiblings(PROD, names));
  });
});
