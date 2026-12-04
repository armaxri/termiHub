import { describe, expect, it } from "vitest";

import { splitUrlForTruncation } from "./urlTruncation";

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
