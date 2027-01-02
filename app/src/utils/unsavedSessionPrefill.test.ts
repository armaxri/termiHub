import { describe, it, expect } from "vitest";
import { editorPrefillFromSession, withoutSessionSecrets } from "./unsavedSessionPrefill";

// #10235: an unsaved session (Quick connect, a Recent entry) opens the real
// connection editor prefilled from its config, never a second hand-built form.

describe("editorPrefillFromSession (#10235)", () => {
  it("carries type, host, port, user, auth method and key path", () => {
    const prefill = editorPrefillFromSession({
      type: "ssh",
      config: {
        host: "db.internal",
        port: 2222,
        username: "ops",
        authMethod: "key",
        keyPath: "~/.ssh/id_work",
      },
    });
    expect(prefill).toEqual({
      type: "ssh",
      config: {
        host: "db.internal",
        port: 2222,
        username: "ops",
        authMethod: "key",
        keyPath: "~/.ssh/id_work",
      },
    });
  });

  it("never carries a secret or a claim to a saved one", () => {
    const prefill = editorPrefillFromSession({
      type: "ssh",
      config: {
        host: "h",
        password: "hunter2",
        passphrase: "p",
        keyPassphrase: "k",
        savePassword: true,
      },
    });
    expect(prefill.config).toEqual({ host: "h" });
  });

  it("names the Recent entry it promotes, when given", () => {
    const prefill = editorPrefillFromSession(
      { type: "telnet", config: { host: "switch", port: 23 } },
      "telnet:switch:23"
    );
    expect(prefill.promotes).toBe("telnet:switch:23");
  });

  it("does not change the config it was given", () => {
    const config = { type: "ssh", config: { host: "h", password: "x" } };
    editorPrefillFromSession(config);
    expect(config.config.password).toBe("x");
  });
});

describe("withoutSessionSecrets", () => {
  it("keeps savePassword, which history never needed stripped", () => {
    expect(
      withoutSessionSecrets({
        type: "ssh",
        config: { host: "h", password: "x", savePassword: true },
      })
    ).toEqual({ type: "ssh", config: { host: "h", savePassword: true } });
  });
});
