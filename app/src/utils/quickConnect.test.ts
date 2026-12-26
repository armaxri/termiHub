import { describe, it, expect } from "vitest";
import type { ConnectionTypeInfo } from "@/services/api";
import {
  hostQueryConfig,
  keptUserNote,
  parseHostQuery,
  parseTarget,
  splitHostField,
  parseQuickConnect,
  parseQuickConnectInput,
  quickConnectConfig,
  quickConnectUserError,
} from "./quickConnect";

/** The parts of the SSH schema the new-connection defaults read (#9356). */
const SSH_TYPE = {
  typeId: "ssh",
  displayName: "SSH",
  icon: "ssh",
  schema: {
    groups: [
      {
        key: "connection",
        label: "Connection",
        fields: [
          { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
          { key: "username", label: "Username", fieldType: { type: "text" }, required: false },
        ],
      },
      {
        key: "authentication",
        label: "Authentication",
        fields: [
          {
            key: "authMethod",
            label: "Method",
            fieldType: {
              type: "select",
              options: [
                { value: "key", label: "SSH key" },
                { value: "password", label: "Password" },
                { value: "agent", label: "SSH agent" },
              ],
            },
            required: true,
            default: "key",
          },
          { key: "keyPath", label: "Key path", fieldType: { type: "text" }, required: false },
        ],
      },
    ],
  },
  capabilities: { monitoring: true, fileBrowser: true, resize: true, persistent: false },
} as unknown as ConnectionTypeInfo;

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

describe("parseQuickConnectInput (#9356)", () => {
  it.each([
    ["db01:99999", "Port must be a number from 1 to 65535"],
    ["db01:0", "Port must be a number from 1 to 65535"],
    ["db01:abc", "Port must be a number from 1 to 65535"],
    ["ops@db01:", "Port must be a number from 1 to 65535"],
    ["[::1]:70000", "Port must be a number from 1 to 65535"],
    ["db 01", "A host can't contain spaces"],
    ["my user@db01", "A user name can't contain spaces"],
    ["", "Enter a host to connect to, e.g. user@host or host:port"],
    ["ops@", "Enter a host to connect to, e.g. user@host or host:port"],
  ])("refuses %j with a reason", (text, error) => {
    expect(parseQuickConnectInput(text)).toEqual({ ok: false, error });
    expect(parseQuickConnect(text)).toBeNull();
  });

  it("never folds a bad port into the host", () => {
    expect(parseQuickConnect("db01:99999")).toBeNull();
  });

  it("keeps a bare IPv6 address whole", () => {
    expect(parseQuickConnectInput("ops@fe80::1")).toEqual({
      ok: true,
      target: { username: "ops", host: "fe80::1", port: 22 },
    });
  });
});

describe("parseTarget (#9357)", () => {
  it.each([
    ["ops@db01:2222", { username: "ops", host: "db01", port: 2222 }],
    ["ops@db01.example.com", { username: "ops", host: "db01.example.com", port: null }],
    ["ssh://ops@db01", { username: "ops", host: "db01", port: null }],
    ["SSH://ops@db01:2222/", { username: "ops", host: "db01", port: 2222 }],
    ["telnet://router:23", { host: "router", port: 23 }],
    ["[::1]:2022", { host: "::1", port: 2022 }],
    ["ops@[fe80::1]:22", { username: "ops", host: "fe80::1", port: 22 }],
    ["fe80::1", { host: "fe80::1", port: null }],
    ["db01", { host: "db01", port: null }],
  ])("reads %j", (text, target) => {
    expect(parseTarget(text)).toEqual({ ok: true, target });
  });

  it.each([
    ["db01:99999", "Port must be a number from 1 to 65535"],
    ["ssh://db01:abc", "Port must be a number from 1 to 65535"],
    ["http://db01", "Port must be a number from 1 to 65535"],
    ["ssh://", "Enter a host to connect to, e.g. user@host or host:port"],
  ])("refuses %j", (text, error) => {
    expect(parseTarget(text)).toEqual({ ok: false, error });
  });

  it("is the parser quick connect reads with: ssh:// is dropped there too", () => {
    expect(parseQuickConnect("ssh://ops@db01")).toEqual({
      username: "ops",
      host: "db01",
      port: 22,
    });
  });

  it.each([
    ["telnet://router", "Quick connect opens SSH only; create a Telnet connection for telnet://"],
    ["RDP://desk", "Quick connect opens SSH only; create an RDP connection for rdp://"],
    ["vnc://kiosk:5901", "Quick connect opens SSH only; create a VNC connection for vnc://"],
    ["sftp://ops@db01", "Quick connect opens SSH only; create an SFTP connection for sftp://"],
    ["http://db01", "Quick connect opens SSH only; type user@host or ssh://user@host"],
  ])("quick connect refuses %j instead of opening SSH to it", (text, error) => {
    expect(parseQuickConnectInput(text)).toEqual({ ok: false, error });
    expect(parseQuickConnect(text)).toBeNull();
  });
});

describe("splitHostField (#9357)", () => {
  const all = { hasPort: true, hasUsername: true };

  it("fills Host, Port and an empty Username", () => {
    expect(splitHostField("ops@db01:2222", { ...all, currentUsername: "" })).toEqual({
      patch: { host: "db01", port: 2222, username: "ops" },
    });
  });

  it("keeps a different Username and says which user it kept", () => {
    const split = splitHostField("ssh://ops@db01", { ...all, currentUsername: "root" });
    expect(split).toEqual({
      patch: { host: "db01" },
      keptUser: { kept: "root", typed: "ops" },
    });
    expect(keptUserNote(split!.keptUser!)).toBe("Kept user root; the host you typed named ops.");
  });

  it("takes the host quietly when Username already names the typed user", () => {
    expect(splitHostField("ops@db01", { ...all, currentUsername: "ops" })).toEqual({
      patch: { host: "db01" },
    });
  });

  it.each(["db01", "fe80::1", "[::1]", "db01:99999", ""])("has nothing to split in %j", (text) => {
    expect(splitHostField(text, all)).toBeNull();
  });

  it("leaves a part the form has no field for in Host", () => {
    expect(splitHostField("db01:2222", { hasPort: false, hasUsername: true })).toBeNull();
    expect(splitHostField("ops@db01", { hasPort: true, hasUsername: false })).toBeNull();
  });
});

describe("quickConnectUserError (#9356)", () => {
  it("asks for a user when neither user@ nor a default user gives one", () => {
    expect(quickConnectUserError({ host: "db01", port: 22 })).toBe(
      "Add user@ or set a default user in Settings"
    );
  });

  it("is null when there is a user", () => {
    expect(quickConnectUserError({ username: "ops", host: "db01", port: 22 })).toBeNull();
  });
});

describe("quickConnectConfig", () => {
  it("builds an SSH config with user, host and port", () => {
    const { config } = quickConnectConfig({ username: "admin", host: "h", port: 22 });
    expect(config).toMatchObject({ host: "h", port: 22, username: "admin" });
  });

  it("omits the username when absent", () => {
    const { type, config } = quickConnectConfig({ host: "h", port: 22 });
    expect(type).toBe("ssh");
    expect(config).not.toHaveProperty("username");
  });

  // #9356: without a method the backend fell back to password auth with an
  // empty secret, so keys and the default identities were never tried.
  it("carries an auth method even before the SSH type is known", () => {
    const { config } = quickConnectConfig({ username: "ops", host: "db01", port: 22 });
    expect(config.authMethod).toBe("key");
  });

  it("starts from the new-connection defaults of the SSH type", () => {
    const { config } = quickConnectConfig(
      { username: "ops", host: "db01", port: 2222 },
      { sshType: SSH_TYPE, settings: {} }
    );
    expect(config).toMatchObject({ host: "db01", port: 2222, username: "ops", authMethod: "key" });
    expect(config.keyPath).toBeUndefined();
  });

  it("applies Settings' Default SSH key", () => {
    const settings = { defaultSshKeyPath: "~/.ssh/id_work" };
    for (const sshType of [SSH_TYPE, undefined]) {
      const { config } = quickConnectConfig(
        { username: "ops", host: "db01", port: 22 },
        {
          sshType,
          settings,
        }
      );
      expect(config).toMatchObject({ authMethod: "key", keyPath: "~/.ssh/id_work" });
    }
  });

  it("applies Settings' Default user when the target has none", () => {
    const { config } = quickConnectConfig(
      { host: "db01", port: 22 },
      { sshType: SSH_TYPE, settings: { defaultUser: "deploy" } }
    );
    expect(config.username).toBe("deploy");
  });

  it("lets a typed user win over the Default user", () => {
    const { config } = quickConnectConfig(
      { username: "ops", host: "db01", port: 22 },
      { sshType: SSH_TYPE, settings: { defaultUser: "deploy" } }
    );
    expect(config.username).toBe("ops");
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
