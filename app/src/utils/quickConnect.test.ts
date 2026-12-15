import { describe, it, expect } from "vitest";
import {
  hostQueryConfig,
  parseHostQuery,
  parseQuickConnect,
  quickConnectConfig,
} from "./quickConnect";

describe("parseQuickConnect", () => {
  it("parses user@host", () => {
    expect(parseQuickConnect("admin@prod-db")).toEqual({
      username: "admin",
      host: "prod-db",
      port: 22,
    });
  });

  it("parses user@host:port", () => {
    expect(parseQuickConnect("admin@prod-db:2222")).toEqual({
      username: "admin",
      host: "prod-db",
      port: 2222,
    });
  });

  it("uses the default user when the user is omitted", () => {
    expect(parseQuickConnect("prod-db", "root")).toEqual({
      username: "root",
      host: "prod-db",
      port: 22,
    });
  });

  it("leaves username undefined when omitted and no default", () => {
    expect(parseQuickConnect("prod-db")).toEqual({
      username: undefined,
      host: "prod-db",
      port: 22,
    });
  });

  it("parses bracketed IPv6 with a port", () => {
    expect(parseQuickConnect("admin@[::1]:2222")).toEqual({
      username: "admin",
      host: "::1",
      port: 2222,
    });
  });

  it("returns null for empty or host-less input", () => {
    expect(parseQuickConnect("")).toBeNull();
    expect(parseQuickConnect("   ")).toBeNull();
    expect(parseQuickConnect("user@")).toBeNull();
  });

  it("prefers an explicit user over the default", () => {
    expect(parseQuickConnect("me@host", "root")?.username).toBe("me");
  });
});

describe("quickConnectConfig", () => {
  it("builds an SSH config with user, host and port", () => {
    expect(quickConnectConfig({ username: "admin", host: "h", port: 22 })).toEqual({
      type: "ssh",
      config: { host: "h", port: 22, username: "admin" },
    });
  });

  it("omits the username when absent", () => {
    expect(quickConnectConfig({ host: "h", port: 22 })).toEqual({
      type: "ssh",
      config: { host: "h", port: 22 },
    });
  });
});

describe("parseHostQuery (#6685)", () => {
  it.each([
    ["db01.example.com", { host: "db01.example.com" }],
    ["10.0.0.5", { host: "10.0.0.5" }],
    ["  10.0.0.5  ", { host: "10.0.0.5" }],
    ["10.0.0.5:2222", { host: "10.0.0.5", port: 2222 }],
    ["::1", { host: "::1" }],
    ["fe80::1ff:fe23:4567:890a", { host: "fe80::1ff:fe23:4567:890a" }],
    ["[::1]:2222", { host: "::1", port: 2222 }],
    ["[2001:db8::1]", { host: "2001:db8::1" }],
    ["admin@db01", { username: "admin", host: "db01" }],
    ["admin@db01.example.com:2200", { username: "admin", host: "db01.example.com", port: 2200 }],
    ["root@192.168.1.10", { username: "root", host: "192.168.1.10" }],
    ["db01:2222", { host: "db01", port: 2222 }],
    ["my-host.local", { host: "my-host.local" }],
    // #7564: IPv4-mapped and zoned IPv6 literals are valid addresses.
    ["::ffff:192.0.2.1", { host: "::ffff:192.0.2.1" }],
    ["::ffff:10.0.0.5", { host: "::ffff:10.0.0.5" }],
    ["fe80::1%en0", { host: "fe80::1%en0" }],
    ["admin@fe80::1%en0", { username: "admin", host: "fe80::1%en0" }],
    ["[fe80::1%eth0]:2222", { host: "fe80::1%eth0", port: 2222 }],
    ["[::1]:22", { host: "::1", port: 22 }],
    ["root@[::ffff:192.0.2.1]:2200", { username: "root", host: "::ffff:192.0.2.1", port: 2200 }],
    ["0.0.0.0", { host: "0.0.0.0" }],
    ["255.255.255.255", { host: "255.255.255.255" }],
  ])("reads %j as a host", (input, expected) => {
    expect(parseHostQuery(input)).toEqual(expected);
  });

  it.each([
    "",
    "   ",
    "settings",
    "db01",
    "open terminal",
    "zzzz-nothing",
    "1.2.3",
    "v1.2",
    "3.14",
    "256.1.1.1.1",
    "@host",
    "user@",
    "a@b@c.com",
    "host:abc",
    "host:99999",
    "host:0",
    "foo:bar",
    "-bad.example.com",
    "foo..com",
    "foo.",
    "http://example.com",
    "user name@host.com",
    "1:2:3:4:5:6:7:8:9",
    "1::2::3",
    // #7564: still not addresses once ipaddr.js does the checking.
    "999.1.1.1",
    "256.1.1.1",
    "01.2.3.4",
    "0x7f.0.0.1",
    "127.1",
    "::ffff:999.1.1.1",
    "fe80::1%",
    "%en0",
    "[fe80::1%]:22",
    "gggg::1",
  ])("does not read %j as a host", (input) => {
    expect(parseHostQuery(input)).toBeNull();
  });
});

describe("hostQueryConfig (#6685)", () => {
  it("fills in only what was typed", () => {
    expect(hostQueryConfig({ host: "db01.example.com" })).toEqual({
      type: "ssh",
      config: { host: "db01.example.com" },
    });
    expect(hostQueryConfig({ username: "admin", host: "db01", port: 2222 })).toEqual({
      type: "ssh",
      config: { host: "db01", port: 2222, username: "admin" },
    });
  });
});
