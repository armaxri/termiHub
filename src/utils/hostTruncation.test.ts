/**
 * #6415: the SSH chip and the host chip cut a host name the same way, at a
 * label boundary, keeping the whole registrable domain (and the port) visible.
 */
import { describe, expect, it } from "vitest";
import { registrableDomain, splitHostForTruncation } from "./hostTruncation";

const LONG = "build-server-in-the-frankfurt-datacenter.example.com";

describe("splitHostForTruncation (#6415)", () => {
  it("cuts the SSH target and the bare host at the same label boundary", () => {
    const ssh = splitHostForTruncation(`SSH: deploy@${LONG}:22`);
    const host = splitHostForTruncation(LONG);
    expect(ssh).toEqual({
      head: "SSH: deploy@build-server-in-the-frankfurt-datacenter.",
      tail: "example.com:22",
    });
    expect(host).toEqual({
      head: "build-server-in-the-frankfurt-datacenter.",
      tail: "example.com",
    });
  });

  it("never starts the tail with a space or a dot", () => {
    for (const text of [LONG, `SSH: ${LONG}:2222`, `deploy@${LONG}`]) {
      const parts = splitHostForTruncation(text)!;
      expect(parts.head + parts.tail).toBe(text);
      expect(parts.tail).not.toMatch(/^[\s.]/u);
    }
  });

  it("keeps a two-part public suffix with its name", () => {
    expect(splitHostForTruncation("very-long-build-host-name-01.lab.example.co.uk")).toEqual({
      head: "very-long-build-host-name-01.lab.",
      tail: "example.co.uk",
    });
  });

  it("leaves a short host whole, only the prefix may give way", () => {
    expect(splitHostForTruncation("SSH: deploy@db.example.com:22")).toEqual({
      head: "SSH: deploy@",
      tail: "db.example.com:22",
    });
    expect(splitHostForTruncation("db.example.com")).toBeNull();
  });

  it("does not cut an IP address or a name without a domain", () => {
    expect(splitHostForTruncation("SSH: root@192.168.100.200:22")).toEqual({
      head: "SSH: root@",
      tail: "192.168.100.200:22",
    });
    expect(splitHostForTruncation("build-box-in-the-lab-number-one")).toBeNull();
  });

  it("leaves a jump chain to the generic cut", () => {
    expect(splitHostForTruncation(`deploy@${LONG}:22 via bastion.example.com:22`)).toBeNull();
  });
});

describe("registrableDomain", () => {
  it("is the name under the public suffix", () => {
    expect(registrableDomain(LONG)).toBe("example.com");
    expect(registrableDomain("a.b.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("example.com")).toBe("example.com");
  });
});
