import { describe, expect, it } from "vitest";
import { hostKeyRoleText } from "./hostKeyRole";

describe("hostKeyRoleText (#6968)", () => {
  it("names a hop by its place in the chain", () => {
    expect(hostKeyRoleText({ kind: "jumpHost", index: 1, count: 2 })).toBe("Jump host 1 of 2");
  });

  it("says how many hops a target sits behind", () => {
    expect(hostKeyRoleText({ kind: "target", hops: 1 })).toBe("1 jump host");
    expect(hostKeyRoleText({ kind: "target", hops: 3 })).toBe("3 jump hosts");
  });

  it("has nothing to say for a direct connect", () => {
    expect(hostKeyRoleText(undefined)).toBeUndefined();
    expect(hostKeyRoleText(null)).toBeUndefined();
  });
});
