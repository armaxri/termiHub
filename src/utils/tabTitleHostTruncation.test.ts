/**
 * #6421: a tab titled with a host cuts it the way the status bar does
 * (hostTruncation.ts): at a label boundary, the whole domain kept, never a
 * stub such as `…mple.com`.
 */
import { describe, expect, it } from "vitest";
import { splitTabTitle } from "./tabTitleTruncation";

describe("splitTabTitle for a host (#6421)", () => {
  it("keeps the whole domain of a user@host title", () => {
    expect(splitTabTitle("deploy@build-server-in-the-frankfurt-datacenter.example.com")).toEqual({
      head: "deploy@build-server-in-the-frankfurt-datacenter.",
      tail: "example.com",
    });
  });

  it("keeps the port and a duplicate counter with the domain", () => {
    expect(splitTabTitle("deploy@build-server-frankfurt.example.co.uk:2222 (2)")).toEqual({
      head: "deploy@build-server-frankfurt.",
      tail: "example.co.uk:2222 (2)",
    });
  });

  it("leaves titles that are not a user@host as they were", () => {
    // A file name is no host, even with dots in it. Its tail starts after a
    // separator, like any name's (#6413): the dot goes into the "…".
    expect(splitTabTitle("tabTitleTruncation.test.ts").tail).toBe("test.ts");
    expect(splitTabTitle("Production database replica eu-central 4").tail).toBe("eu-central 4");
  });
});
