import { describe, it, expect } from "vitest";
import { readOnlyBannerText, readOnlyNotice, readOnlyRoute, type ReadOnlyFacts } from "./readOnly";

const base: ReadOnlyFacts = {
  writable: false,
  advanced: true,
  execCapable: true,
  elevated: false,
};

describe("readOnlyRoute (#8664)", () => {
  it("is null for a writable or unknown file", () => {
    expect(readOnlyRoute({ ...base, writable: true })).toBeNull();
    expect(readOnlyRoute({ ...base, writable: "unknown" })).toBeNull();
  });

  it("offers sudo when a shell can elevate", () => {
    expect(readOnlyRoute(base)).toBe("sudo");
  });

  it("is elevated once the session is elevated", () => {
    expect(readOnlyRoute({ ...base, elevated: true })).toBe("elevated");
  });

  it("offers a copy with no sudo route: SFTP-only, a listing hint, or a local file", () => {
    expect(readOnlyRoute({ ...base, execCapable: false })).toBe("copy");
    expect(readOnlyRoute({ ...base, advanced: false })).toBe("copy");
    expect(readOnlyRoute({ ...base, advanced: false, execCapable: false })).toBe("copy");
  });
});

describe("readOnlyBannerText (#8664)", () => {
  it("names the toolbar's sudo action", () => {
    expect(readOnlyBannerText("sudo", { remote: true, host: "web1" })).toBe(
      "This file is read-only for your login on web1. Use Save with sudo… or Save a copy… to keep your changes."
    );
  });

  it("says a local file is read-only for you and points to Save a copy…", () => {
    expect(readOnlyBannerText("copy", { remote: false, host: null })).toBe(
      "This file is read-only for you. Use Save a copy… to keep your changes."
    );
  });

  it("names only the local copy while the link is down (#10302)", () => {
    const text =
      "This file is read-only for your login on web1. Save a copy on this computer to keep your changes.";
    expect(readOnlyBannerText("sudo", { remote: true, host: "web1", linkDown: true })).toBe(text);
    expect(readOnlyBannerText("elevated", { remote: true, host: "web1", linkDown: true })).toBe(
      text
    );
    expect(readOnlyBannerText("copy", { remote: true, host: "web1", linkDown: true })).toBe(text);
  });

  it("falls back to the server when the host is unknown", () => {
    expect(readOnlyBannerText("elevated", { remote: true, host: null })).toBe(
      "This file is read-only for your login on the server. Save writes it with sudo, as root."
    );
  });
});

describe("readOnlyNotice (#8665)", () => {
  it("splits the notice into what is true and how to keep the changes", () => {
    expect(readOnlyNotice("sudo", { remote: true, host: "web1" })).toEqual({
      heading: "This file is read-only for your login on web1.",
      detail: "Use Save with sudo… or Save a copy… to keep your changes.",
    });
  });
});
