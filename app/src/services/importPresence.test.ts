import { describe, it, expect } from "vitest";
import type { SavedConnection } from "@/types/connection";
import { createPresenceIndex, endpointKey, presentInFolder } from "./importPresence";

function conn(overrides: Partial<SavedConnection> & { settings?: Record<string, unknown> }) {
  const { settings, ...rest } = overrides;
  return {
    id: "c1",
    name: "bastion",
    folderId: null,
    config: {
      type: "ssh",
      config: settings ?? { host: "bastion.example.com", port: 22, username: "jump" },
    },
    ...rest,
  } as SavedConnection;
}

const BASTION = {
  name: "bastion",
  type: "ssh",
  settings: { host: "bastion.example.com", port: 22, username: "jump" },
};

describe("endpointKey", () => {
  it("normalises host case, a missing port and the jump chain", () => {
    expect(endpointKey({ host: " Web.Example.com ", username: "u" })).toBe("u@web.example.com:22|");
    expect(endpointKey({ host: "h", port: "2222", proxyJump: [{ host: "J1" }] })).toBe(
      "@h:2222|j1"
    );
    expect(endpointKey({ port: "COM3" })).toBeNull();
  });
});

describe("createPresenceIndex", () => {
  it("matches by name in the same folder and type", () => {
    const index = createPresenceIndex([conn({ settings: { host: "other" } })]);
    expect(index.isPresent(BASTION, null)).toBe(true);
  });

  it("matches a renamed connection by its endpoint", () => {
    const index = createPresenceIndex([conn({ name: "Jump box" })]);
    expect(index.isPresent(BASTION, null)).toBe(true);
  });

  it("does not match in another folder", () => {
    const index = createPresenceIndex([conn({ folderId: "Work" })]);
    expect(index.isPresent(BASTION, null)).toBe(false);
    expect(index.isPresent(BASTION, "Work")).toBe(true);
  });

  it("does not match a connection of another type", () => {
    const index = createPresenceIndex([
      conn({ config: { type: "telnet", config: { host: "bastion.example.com" } } }),
    ]);
    expect(index.isPresent(BASTION, null)).toBe(false);
  });

  it("matches a hostless row (serial) by name only", () => {
    const serial = conn({
      name: "console",
      config: { type: "serial", config: { port: "COM3" } },
    });
    const index = createPresenceIndex([serial]);
    const candidate = { name: "console", type: "serial", settings: { port: "COM4" } };
    expect(index.isPresent(candidate, null)).toBe(true);
    expect(index.isPresent({ ...candidate, name: "other" }, null)).toBe(false);
  });

  it("does not match a different user on the same host", () => {
    const index = createPresenceIndex([conn({ name: "x" })]);
    expect(
      index.isPresent(
        { ...BASTION, name: "y", settings: { ...BASTION.settings, username: "root" } },
        null
      )
    ).toBe(false);
  });
});

describe("presentInFolder", () => {
  it("returns the indexes of the present candidates", () => {
    const fresh = { ...BASTION, name: "new", settings: { host: "new.example.com" } };
    expect([...presentInFolder([fresh, BASTION], null, [conn({})])]).toEqual([1]);
  });
});
