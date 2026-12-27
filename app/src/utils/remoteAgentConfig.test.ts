import { describe, expect, it } from "vitest";
import type { RemoteAgentConfig } from "@/types/generated/RemoteAgentConfig";
import {
  agentSshTestConfig,
  remoteAgentConfigToRecord,
  sameAgentTransport,
  toRemoteAgentConfig,
} from "./remoteAgentConfig";

describe("remoteAgentConfig conversions (#3162)", () => {
  it("builds a well-formed DTO from a minimal form bag, defaulting required fields", () => {
    const config = toRemoteAgentConfig({});
    expect(config).toEqual({
      host: "",
      port: 22,
      username: "",
      authMethod: "password",
    });
  });

  it("reads each field from the form bag with the right type", () => {
    const config = toRemoteAgentConfig({
      host: "pi.local",
      port: 2222,
      username: "pi",
      authMethod: "key",
      keyPath: "~/.ssh/id_ed25519",
      savePassword: true,
      agentPath: "~/bin/termihub-agent",
      allowSelfUpdate: false,
      updateStrategy: "coordinated",
      externalConnectionFiles: [{ path: "/etc/agent.json", enabled: true }],
    });
    expect(config).toEqual({
      host: "pi.local",
      port: 2222,
      username: "pi",
      authMethod: "key",
      keyPath: "~/.ssh/id_ed25519",
      savePassword: true,
      agentPath: "~/bin/termihub-agent",
      allowSelfUpdate: false,
      updateStrategy: "coordinated",
      externalConnectionFiles: [{ path: "/etc/agent.json", enabled: true }],
    });
  });

  it("falls back to defaults for wrongly-typed required fields", () => {
    const config = toRemoteAgentConfig({
      host: 123,
      port: "2222",
      username: null,
      authMethod: "bogus",
    });
    expect(config).toEqual({ host: "", port: 22, username: "", authMethod: "password" });
  });

  it("drops malformed external-connection-file entries", () => {
    const config = toRemoteAgentConfig({
      host: "h",
      port: 22,
      username: "u",
      authMethod: "agent",
      externalConnectionFiles: [
        { path: "/ok", enabled: true },
        { path: 5, enabled: true },
        { path: "/no-enabled" },
        "not-an-object",
        null,
      ],
    });
    expect(config.externalConnectionFiles).toEqual([{ path: "/ok", enabled: true }]);
  });

  it("ignores an unknown updateStrategy value", () => {
    const config = toRemoteAgentConfig({
      host: "h",
      port: 22,
      username: "u",
      authMethod: "agent",
      updateStrategy: "later",
    });
    expect(config.updateStrategy).toBeUndefined();
  });

  it("projects a DTO back into a form bag, copying only present optionals", () => {
    const config: RemoteAgentConfig = {
      host: "pi.local",
      port: 2222,
      username: "pi",
      authMethod: "password",
      password: "secret",
      savePassword: true,
    };
    expect(remoteAgentConfigToRecord(config)).toEqual({
      host: "pi.local",
      port: 2222,
      username: "pi",
      authMethod: "password",
      password: "secret",
      savePassword: true,
    });
  });

  it("round-trips a full DTO through record and back without dropping fields", () => {
    const config: RemoteAgentConfig = {
      host: "pi.local",
      port: 2222,
      username: "pi",
      authMethod: "key",
      keyPath: "~/.ssh/id_ed25519",
      savePassword: false,
      credentialRef: "nc-shared",
      agentPath: "~/bin/termihub-agent",
      externalConnectionFiles: [
        { path: "/etc/agent.json", enabled: true },
        { path: "/etc/other.json", enabled: false },
      ],
      allowSelfUpdate: true,
      updateStrategy: "immediate",
    };
    expect(toRemoteAgentConfig(remoteAgentConfigToRecord(config))).toEqual(config);
  });
  // #3377: an agent host behind a 2FA bastion can pick keyboard-interactive.
  it("keeps every supported auth method, including keyboard-interactive", () => {
    for (const authMethod of ["password", "key", "agent", "keyboard-interactive"] as const) {
      const config = toRemoteAgentConfig({ host: "h", port: 22, username: "u", authMethod });
      expect(config.authMethod).toBe(authMethod);
    }
  });

  it("round-trips a keyboard-interactive DTO without inventing a password", () => {
    const config: RemoteAgentConfig = {
      host: "bastion.example.com",
      port: 22,
      username: "ops",
      authMethod: "keyboard-interactive",
    };
    const record = remoteAgentConfigToRecord(config);
    expect(record).toEqual({
      host: "bastion.example.com",
      port: 22,
      username: "ops",
      authMethod: "keyboard-interactive",
    });
    expect(toRemoteAgentConfig(record)).toEqual(config);
  });
});

describe("agentSshTestConfig (#9358)", () => {
  it("is the agent's SSH transport, without its agent settings", () => {
    expect(
      agentSshTestConfig({
        host: "lab",
        port: 2222,
        username: "ops",
        authMethod: "key",
        keyPath: "~/.ssh/id_ed25519",
        savePassword: true,
        agentPath: "/opt/termihub-agent",
        updateStrategy: "deferred",
      })
    ).toEqual({
      type: "ssh",
      config: {
        host: "lab",
        port: 2222,
        username: "ops",
        authMethod: "key",
        keyPath: "~/.ssh/id_ed25519",
      },
    });
  });

  it("carries a typed password", () => {
    const { config } = agentSshTestConfig({
      host: "lab",
      username: "ops",
      authMethod: "password",
      password: "pw",
    });
    expect(config).toMatchObject({ port: 22, password: "pw" });
  });
});

describe("sameAgentTransport (#9358)", () => {
  const base: RemoteAgentConfig = { host: "lab", port: 22, username: "ops", authMethod: "agent" };

  it("ignores settings that do not change how the agent is reached", () => {
    expect(sameAgentTransport(base, { ...base, updateStrategy: "deferred" })).toBe(true);
  });

  it("tells a changed host, user or key apart", () => {
    expect(sameAgentTransport(base, { ...base, host: "lab2" })).toBe(false);
    expect(sameAgentTransport(base, { ...base, username: "root" })).toBe(false);
    expect(sameAgentTransport(base, { ...base, keyPath: "~/.ssh/k" })).toBe(false);
  });
});
