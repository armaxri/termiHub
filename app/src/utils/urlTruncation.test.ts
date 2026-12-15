import { describe, expect, it } from "vitest";

import { chooseUrlCut, splitUrlForTruncation } from "./urlTruncation";

const join = (text: string) => Object.values(splitUrlForTruncation(text) ?? {}).join("");

describe("splitUrlForTruncation (#6439)", () => {
  it("keeps the registrable domain and the last segment as pieces of their own", () => {
    expect(splitUrlForTruncation("api.staging.example.com/v2/health/readiness")).toEqual({
      head: "api",
      hostMiddle: ".staging.",
      domain: "example.com/",
      pathMiddle: "v2/health",
      last: "/readiness",
    });
  });

  it("is the URL again when joined", () => {
    for (const url of [
      "api.staging.example.com/v2/health/readiness",
      "https://a.b.c.example.co.uk:8443/x/y/z?verbose=1",
      "documentation.internal.example.org/status",
      "build.example.com/api/v1/jobs/",
    ]) {
      expect(join(url)).toBe(url);
    }
  });

  it("keeps a country's second-level suffix with the domain", () => {
    const parts = splitUrlForTruncation("https://a.b.c.example.co.uk:8443/x/y/z?verbose=1");
    expect(parts?.head).toBe("https://a");
    expect(parts?.hostMiddle).toBe(".b.c.");
    expect(parts?.domain).toBe("example.co.uk:8443/");
    expect(parts?.last).toBe("/z?verbose=1");
  });

  it("drops only the subdomains when the path has one segment", () => {
    expect(splitUrlForTruncation("documentation.internal.example.org/status")).toEqual({
      head: "documentation",
      hostMiddle: ".internal.",
      domain: "example.org",
      pathMiddle: "",
      last: "/status",
    });
  });

  it("drops only the path's middle when the host has one subdomain", () => {
    expect(splitUrlForTruncation("api.example.com/v2/health/readiness")).toEqual({
      head: "api.",
      hostMiddle: "",
      domain: "example.com/",
      pathMiddle: "v2/health",
      last: "/readiness",
    });
  });

  it("keeps a trailing slash with the last segment", () => {
    expect(splitUrlForTruncation("build.example.com/api/v1/jobs/")?.last).toBe("/jobs/");
  });

  it("leaves what it cannot cut this way to the name cut", () => {
    expect(splitUrlForTruncation("api.example.com/readiness")).toBeNull();
    expect(splitUrlForTruncation("192.168.1.20/a/b/c")).toBeNull();
    expect(splitUrlForTruncation("localhost:8080/a/b")).toBeNull();
    expect(splitUrlForTruncation("Production database replica")).toBeNull();
  });
});

describe("chooseUrlCut (#6503)", () => {
  // `api` `.staging.` `example.com/` `v2/health` `/readiness`, "…" is 5 wide.
  const widths = { head: 20, host: 50, domain: 80, path: 120, last: 60, ellipsis: 5, wraps: true };
  // Line 1 whole: 150, host cut: 105. Line 2 whole: 180, path cut: 65.

  it("keeps the whole URL when it fits", () => {
    expect(chooseUrlCut(widths, 330)).toEqual({ dropHost: false, dropPath: false, wrap: false });
  });

  it("drops the path's middle first", () => {
    expect(chooseUrlCut(widths, 215)).toEqual({ dropHost: false, dropPath: true, wrap: false });
  });

  it("keeps the full host on its own line before dropping the subdomains", () => {
    // `api.staging.example.com/` fits alone, `/…/readiness` below it.
    expect(chooseUrlCut(widths, 170)).toEqual({ dropHost: false, dropPath: true, wrap: true });
    // The whole path fits on the second line.
    expect(chooseUrlCut(widths, 190)).toEqual({ dropHost: false, dropPath: false, wrap: true });
  });

  it("drops the subdomains only when the full host does not fit a line", () => {
    expect(chooseUrlCut(widths, 145)).toEqual({ dropHost: true, dropPath: true, wrap: true });
    expect(chooseUrlCut({ ...widths, wraps: false }, 170)).toEqual({
      dropHost: true,
      dropPath: true,
      wrap: false,
    });
  });

  it("puts the path on a second line when not even the cut URL fits", () => {
    expect(chooseUrlCut(widths, 100)).toEqual({ dropHost: true, dropPath: true, wrap: true });
  });
});
