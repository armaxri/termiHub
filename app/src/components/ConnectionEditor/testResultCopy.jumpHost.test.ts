import { describe, it, expect } from "vitest";
import { classifyTestFailure, testFailureFieldLabel, testReachedText } from "./testResultCopy";
import type { SettingsSchema } from "@/types/schema";

const bastion = { host: "bastion", port: 22, username: "jump", authMethod: "agent" };
const inner = { host: "inner", port: 2222, username: "jump", authMethod: "key", keyPath: "~/k" };

/** An SSH target behind `hops`. */
function behind(...hops: Record<string, unknown>[]): Record<string, unknown> {
  return { host: "db", port: 22, username: "ops", authMethod: "password", proxyJump: hops };
}

/** The envelope of a failure at hop `hop`. */
function hopError(code: string, hop: number, host: string, port: number, authRejected = false) {
  return {
    code,
    message: `Jump host hop ${hop + 1} (${host}:${port}): failed`,
    details: { jumpHost: { hop, host, port, authRejected } },
  };
}

const schema = {
  groups: [
    {
      key: "connection",
      label: "Connection",
      fields: [
        { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
        { key: "port", label: "Port", fieldType: { type: "text" }, required: false },
        { key: "username", label: "Username", fieldType: { type: "text" }, required: false },
      ],
    },
  ],
} as unknown as SettingsSchema;

describe("classifyTestFailure at a jump host (#8889)", () => {
  it("heads a refused hop with the hop and points at the hop's port", () => {
    const failure = classifyTestFailure(hopError("refused", 0, "bastion", 22), "ssh", {
      ...behind(bastion),
    });
    expect(failure.heading).toBe("Jump host bastion:22 refused the connection");
    expect(failure.fields).toEqual(["jump-host-port-0"]);
    expect(testFailureFieldLabel(schema, failure)).toBe("Jump host port");
  });

  it("names the hop of a chain by its number", () => {
    const failure = classifyTestFailure(
      hopError("dns", 1, "inner", 2222),
      "ssh",
      behind(bastion, inner)
    );
    expect(failure.heading).toBe("Hop 2 inner:2222 not found");
    expect(failure.fields).toEqual(["jump-host-host-1"]);
    expect(testFailureFieldLabel(schema, failure)).toBe("Hop 2 address");
  });

  it("points a hop's rejected sign-in at the hop's user name, not the target's", () => {
    const failure = classifyTestFailure(
      hopError("spawn_failed", 0, "bastion", 22, true),
      "ssh",
      behind(bastion)
    );
    expect(failure.heading).toBe("Sign-in rejected at jump host bastion:22");
    expect(failure.fields).toEqual(["jump-host-username-0"]);
  });

  it("points a saved-connection hop at its connection picker", () => {
    const failure = classifyTestFailure(
      hopError("refused", 0, "bastion", 22),
      "ssh",
      behind({ connectionId: "lab/bastion", host: "", port: 22, username: "" })
    );
    expect(failure.fields).toEqual(["jump-host-connection-0"]);
    expect(testFailureFieldLabel(schema, failure)).toBe("Jump host connection");
  });

  it("keeps a failure at the target on the target's fields", () => {
    const failure = classifyTestFailure({ code: "refused", message: "x" }, "ssh", behind(bastion));
    expect(failure.heading).toBe("Connection refused");
    expect(failure.fields).toEqual(["port"]);
    expect(testFailureFieldLabel(schema, failure)).toBe("Port");
  });
});

describe("testReachedText through jump hosts (#8889)", () => {
  it("names the jump host the sign-in went through", () => {
    expect(testReachedText("ssh", behind(bastion), "DB")).toBe(
      "Signed in as ops on db:22 via bastion"
    );
  });

  it("counts a chain of jump hosts", () => {
    expect(testReachedText("ssh", behind(bastion, inner), "DB")).toBe(
      "Signed in as ops on db:22 via 2 jump hosts"
    );
  });

  it("names a saved-connection hop by its connection", () => {
    const settings = behind({ connectionId: "lab/bastion", host: "", port: 22, username: "" });
    expect(
      testReachedText("ssh", settings, "DB", (id) => (id === "lab/bastion" ? "Bastion" : undefined))
    ).toBe("Signed in as ops on db:22 via Bastion");
  });

  it("keeps 'Reached' for host types that do not sign in", () => {
    expect(testReachedText("telnet", { host: "switch-1", port: 23 }, "")).toBe(
      "Reached switch-1:23"
    );
  });
});

describe("a hop's rejected sign-in names its own method (#10095)", () => {
  it.each([
    ["password", /Check the user name and password\.$/],
    ["agent", /none of the keys in your ssh-agent/],
    ["keyboard-interactive", /the answers you gave/],
    ["key", /did not accept the key/],
  ])("hop signing in with %s", (authMethod, hint) => {
    const hop = { host: "bastion", port: 22, username: "jump", authMethod };
    const failure = classifyTestFailure(
      hopError("spawn_failed", 0, "bastion", 22, true),
      "ssh",
      behind(hop)
    );
    expect(failure.hint).toMatch(hint);
    expect(failure.hint).not.toMatch(/password or key/);
  });

  it("heads a chain hop's rejection with its number and address", () => {
    const failure = classifyTestFailure(
      hopError("spawn_failed", 1, "inner", 2222, true),
      "ssh",
      behind(bastion, { ...inner, authMethod: "password" })
    );
    expect(failure.heading).toBe("Sign-in rejected at hop 2 inner:2222");
  });
});
