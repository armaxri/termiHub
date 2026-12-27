import { describe, it, expect } from "vitest";
import type { SavedConnection, SshConfigImportConnection } from "@/types/connection";
import {
  agentRouteWarning,
  applyImportedSshHostToAgent,
  canUseAsRemoteAgent,
  remoteAgentPrefillFromSsh,
  sshConfigHostSource,
} from "./remoteAgentFromSsh";

function ssh(config: Record<string, unknown>, type = "ssh"): SavedConnection {
  return { id: "c1", name: "Build Box", folderId: null, config: { type, config } };
}

const HOST: SshConfigImportConnection = {
  name: "lab",
  host: "lab.example.com",
  port: 2200,
  username: "pi",
  authMethod: "agent",
  proxyJump: [],
};

describe("remoteAgentPrefillFromSsh (#9470)", () => {
  it("copies host, port, user, auth, key path and the credential reference", () => {
    const prefill = remoteAgentPrefillFromSsh(
      ssh({
        host: "build.example.com",
        port: 2222,
        username: "builder",
        authMethod: "key",
        keyPath: "~/.ssh/id_build",
        credentialRef: "cred-1",
      })
    );
    expect(prefill).toEqual({
      type: "remote",
      config: {
        host: "build.example.com",
        port: 2222,
        username: "builder",
        authMethod: "key",
        keyPath: "~/.ssh/id_build",
        credentialRef: "cred-1",
      },
      from: { label: "From SSH connection “Build Box”", route: null },
    });
  });

  it("never copies a password or the saved-secret flag", () => {
    const { config } = remoteAgentPrefillFromSsh(
      ssh({ host: "h", authMethod: "password", password: "secret", savePassword: true })
    );
    expect(config).toEqual({ host: "h", authMethod: "password" });
  });

  it("drops a key path that the auth method does not use", () => {
    const { config } = remoteAgentPrefillFromSsh(
      ssh({ host: "h", authMethod: "agent", keyPath: "~/.ssh/id" })
    );
    expect(config.keyPath).toBeUndefined();
  });

  it("names a jump host or a proxy it does not copy", () => {
    const viaJump = remoteAgentPrefillFromSsh(
      ssh({ host: "h", proxyJump: [{ host: "bastion", port: 22, username: "u" }] })
    );
    expect(viaJump.config.proxyJump).toBeUndefined();
    expect(viaJump.from?.route).toBe("jump host");
    const viaProxy = remoteAgentPrefillFromSsh(
      ssh({ host: "h", proxyType: "socks5", proxyHost: "p", proxyPort: 1080 })
    );
    expect(viaProxy.from?.route).toBe("proxy");
    expect(remoteAgentPrefillFromSsh(ssh({ host: "h", proxyType: "none" })).from?.route).toBe(null);
  });

  it("is offered on SSH connections only", () => {
    expect(canUseAsRemoteAgent(ssh({ host: "h" }))).toBe(true);
    expect(canUseAsRemoteAgent(ssh({ host: "h" }, "telnet"))).toBe(false);
  });
});

describe("applyImportedSshHostToAgent (#9470)", () => {
  it("fills target and auth, replaces an old key and keeps agent settings", () => {
    const next = applyImportedSshHostToAgent(
      { host: "old", keyPath: "~/.ssh/old", updateStrategy: "coordinated" },
      HOST
    );
    expect(next).toEqual({
      host: "lab.example.com",
      port: 2200,
      username: "pi",
      authMethod: "agent",
      updateStrategy: "coordinated",
    });
  });

  it("never copies a jump-host chain or proxy", () => {
    const next = applyImportedSshHostToAgent(
      {},
      {
        ...HOST,
        authMethod: "key",
        keyPath: "~/.ssh/id_lab",
        proxyJump: [{ host: "gw", port: 22, username: "pi", authMethod: "agent" }],
        proxy: { proxyType: "socks5", host: "p", port: 1080 },
      }
    );
    expect(Object.keys(next).sort()).toEqual(["authMethod", "host", "keyPath", "port", "username"]);
  });
});

describe("sshConfigHostSource / agentRouteWarning (#9470)", () => {
  it("names the host and its route", () => {
    expect(sshConfigHostSource(HOST)).toEqual({
      label: "From ~/.ssh/config host “lab”",
      route: null,
    });
    const source = sshConfigHostSource({
      ...HOST,
      proxyJump: [{ host: "gw", port: 22, username: "pi", authMethod: "agent" }],
    });
    expect(source.route).toBe("jump host");
    expect(agentRouteWarning(source)).toContain("connects to its host directly");
    expect(agentRouteWarning({ label: "x", route: null })).toBeNull();
  });
});
