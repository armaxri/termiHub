/**
 * The shared SSH route (#9101, telnet #9147): migrating an old one-hop SSH tunnel into the
 * jump-host chain, and which stored secrets of it still apply.
 */
import { describe, it, expect } from "vitest";
import type { SavedConnection } from "@/types/connection";
import {
  hasLegacySshTunnel,
  hasSshRoute,
  legacyRouteSecretAliases,
  migrateLegacySshTunnel,
  routeConditionValues,
  routeHops,
  routeVia,
} from "./sshRoute";

const OLD = {
  host: "127.0.0.1",
  port: 3389,
  useSshTunnel: true,
  sshHost: "gw.corp",
  sshPort: 2222,
  sshUsername: "arne",
  sshAuthMethod: "key",
  sshKeyPath: "~/.ssh/id_ed25519",
};

describe("hasSshRoute", () => {
  it("covers SSH, RDP, VNC and telnet only", () => {
    expect(["ssh", "rdp", "vnc", "telnet"].every(hasSshRoute)).toBe(true);
    expect(["local", "serial", "docker", "wsl"].some(hasSshRoute)).toBe(false);
  });
});

describe("a telnet connection's route (#9147)", () => {
  const hop = { host: "bastion.corp", port: 22, username: "ops", authMethod: "agent" };

  it("reads the shared proxyJump chain, and the legacy jumpHosts alias", () => {
    expect(routeHops({ host: "console.lab", port: 23, proxyJump: [hop] })).toEqual([hop]);
    expect(routeHops({ host: "console.lab", jumpHosts: [hop] })).toEqual([hop]);
    expect(routeHops({ host: "console.lab", port: 23 })).toEqual([]);
  });

  it("has no old one-hop tunnel to migrate", () => {
    const settings = { host: "console.lab", port: 23, proxyJump: [hop] };
    expect(hasLegacySshTunnel(settings)).toBe(false);
    expect(migrateLegacySshTunnel(settings)).toEqual(settings);
  });

  it("derives the same condition values and via line as the other route types", () => {
    expect(routeConditionValues([hop], [])).toEqual({
      "proxyJump.enabled": true,
      "proxyJump.host": "bastion.corp",
    });
    expect(routeVia({ host: "console.lab", proxyJump: [hop] })).toBe("ops@bastion.corp");
  });
});

describe("migrateLegacySshTunnel", () => {
  it("turns an old tunnel into one inline hop and drops the toggle", () => {
    const migrated = migrateLegacySshTunnel(OLD);
    expect(migrated.useSshTunnel).toBeUndefined();
    expect(migrated.proxyJump).toEqual([
      {
        host: "gw.corp",
        port: 2222,
        username: "arne",
        authMethod: "key",
        keyPath: "~/.ssh/id_ed25519",
      },
    ]);
    // The old rows stay, inert, so their stored secrets keep their meaning.
    expect(migrated.sshHost).toBe("gw.corp");
    // No old proxy: the Proxy rows (unused while the tunnel was on) are off.
    expect(migrated.proxyType).toBe("none");
  });

  it("defaults the hop to password auth and port 22, as the old tunnel did", () => {
    const migrated = migrateLegacySshTunnel({ useSshTunnel: true, sshHost: "gw", sshPort: null });
    expect(migrated.proxyJump).toEqual([
      { host: "gw", port: 22, username: "", authMethod: "password" },
    ]);
  });

  it("moves the old tunnel proxy onto the Proxy rows", () => {
    const migrated = migrateLegacySshTunnel({
      ...OLD,
      proxyType: "http",
      proxyHost: "stale",
      sshProxyType: "socks5",
      sshProxyHost: "proxy.corp",
      sshProxyPort: 1081,
      sshProxyUsername: "alice",
    });
    expect(migrated).toMatchObject({
      proxyType: "socks5",
      proxyHost: "proxy.corp",
      proxyPort: 1081,
      proxyUsername: "alice",
    });
  });

  it("drops an off toggle and leaves a direct connection as it is", () => {
    expect(migrateLegacySshTunnel({ host: "h", useSshTunnel: false, sshHost: "gw" })).toEqual({
      host: "h",
      sshHost: "gw",
    });
    const direct = { host: "h" };
    expect(migrateLegacySshTunnel(direct)).toBe(direct);
  });

  it("never replaces an existing chain", () => {
    const hop = { host: "edge", port: 22, username: "e", authMethod: "agent" };
    const migrated = migrateLegacySshTunnel({ ...OLD, proxyJump: [hop] });
    expect(migrated.proxyJump).toEqual([hop]);
    expect(migrated.useSshTunnel).toBeUndefined();
  });
});

describe("legacyRouteSecretAliases", () => {
  it("names the hop that is the old SSH host, and only that one", () => {
    const migrated = migrateLegacySshTunnel(OLD);
    expect(legacyRouteSecretAliases(migrated)).toEqual({ hop: "arne@gw.corp:2222", proxy: false });
    const moved = {
      ...migrated,
      proxyJump: [{ host: "other", port: 2222, username: "arne", authMethod: "password" }],
    };
    expect(legacyRouteSecretAliases(moved).hop).toBeNull();
  });

  it("names the Proxy rows when they are the old tunnel proxy", () => {
    const migrated = migrateLegacySshTunnel({
      ...OLD,
      sshProxyType: "http",
      sshProxyHost: "p",
      sshProxyPort: 3128,
    });
    expect(legacyRouteSecretAliases(migrated).proxy).toBe(true);
    expect(legacyRouteSecretAliases({ ...migrated, proxyHost: "q" }).proxy).toBe(false);
  });
});

describe("routeConditionValues", () => {
  const bastion = {
    id: "Servers/Bastion",
    name: "Bastion",
    config: { type: "ssh", config: { host: "bastion.corp" } },
    folderId: null,
  } as unknown as SavedConnection;

  it("derives nothing without hops", () => {
    expect(routeConditionValues(undefined, [])).toEqual({});
    expect(routeConditionValues([], [])).toEqual({});
  });

  it("names the innermost hop's host, a saved hop's own host", () => {
    expect(
      routeConditionValues(
        [
          { host: "edge", port: 22, username: "", authMethod: "agent" },
          { host: "", port: 22, username: "", authMethod: "", connectionId: bastion.id },
        ],
        [bastion]
      )
    ).toEqual({ "proxyJump.enabled": true, "proxyJump.host": "bastion.corp" });
  });
});

describe("routeVia", () => {
  it("names the innermost hop, or the old tunnel host", () => {
    expect(routeVia({ proxyJump: [{ host: "gw", username: "u" }] })).toBe("u@gw");
    expect(routeVia({ useSshTunnel: true, sshHost: "gw" })).toBe("gw");
    expect(routeVia({ useSshTunnel: false, sshHost: "gw" })).toBeNull();
    expect(routeVia(null)).toBeNull();
  });
});
