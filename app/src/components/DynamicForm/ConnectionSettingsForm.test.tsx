import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SettingsSchema } from "@/types/schema";
import { ConnectionSettingsForm } from "./ConnectionSettingsForm";
import { dispatchCommand, type BridgeDeps } from "@/testbridge/dispatcher";

// Mock Tauri dialog
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn().mockResolvedValue(null),
}));

// Mock serial port listing
vi.mock("@/services/api", () => ({
  listSerialPorts: vi.fn().mockResolvedValue([]),
}));

// Mock KeyPathInput
vi.mock("@/components/Settings/KeyPathInput", () => ({
  KeyPathInput: ({ value }: { value: string }) => (
    <input data-testid="mock-key-path-input" value={value} readOnly />
  ),
}));

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function queryAll(testId: string): NodeListOf<Element> {
  return container.querySelectorAll(`[data-testid="${testId}"]`);
}

function renderForm(
  schema: SettingsSchema,
  settings: Record<string, unknown>,
  onChange: (s: Record<string, unknown>) => void
) {
  act(() => {
    root.render(<ConnectionSettingsForm schema={schema} settings={settings} onChange={onChange} />);
  });
}

const SSH_SCHEMA: SettingsSchema = {
  groups: [
    {
      key: "connection",
      label: "Connection",
      fields: [
        {
          key: "host",
          label: "Host",
          fieldType: { type: "text" },
          required: true,
          placeholder: "example.com",
        },
        {
          key: "port",
          label: "Port",
          fieldType: { type: "port" },
          required: true,
          default: 22,
        },
      ],
    },
    {
      key: "authentication",
      label: "Authentication",
      fields: [
        {
          key: "authMethod",
          label: "Auth Method",
          fieldType: {
            type: "select",
            options: [
              { value: "key", label: "SSH Key" },
              { value: "password", label: "Password" },
            ],
          },
          required: true,
          default: "key",
        },
        {
          key: "keyPath",
          label: "Key Path",
          fieldType: { type: "filePath", kind: "file" },
          required: false,
          visibleWhen: { field: "authMethod", equals: "key" },
        },
        {
          key: "password",
          label: "Password",
          fieldType: { type: "password" },
          required: false,
          visibleWhen: { field: "authMethod", equals: "password" },
        },
      ],
    },
  ],
};

describe("ConnectionSettingsForm", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders all groups and visible fields", () => {
    renderForm(SSH_SCHEMA, { authMethod: "key", port: 22 }, vi.fn());
    expect(query("connection-settings-form")).toBeTruthy();
    expect(query("form-group-connection")).toBeTruthy();
    expect(query("form-group-authentication")).toBeTruthy();
    expect(query("field-host")).toBeTruthy();
    expect(query("field-port")).toBeTruthy();
    expect(query("field-authMethod")).toBeTruthy();
    // Key path visible when authMethod = "key"
    expect(query("dynamic-field-keyPath")).toBeTruthy();
    // Password NOT visible when authMethod = "key"
    expect(query("dynamic-field-password")).toBeNull();
  });

  // Regression for #1820: when the connection type changes, the previous type's
  // value for a field whose name is shared between schemas (both the local shell
  // and SSH have a `shell` field) must not leak into the new type. Without the
  // fix, react-hook-form's per-name value cache re-populated the SSH Advanced →
  // Shell field with the local default shell (`powershell` on Windows), which
  // the user could not clear.
  it("clears a shared-name field when switching to a schema that omits its default (#1820)", () => {
    // A local-shell-like schema whose `shell` field is pre-filled.
    const LOCAL_SCHEMA: SettingsSchema = {
      groups: [
        {
          key: "shell",
          label: "Shell",
          fields: [
            {
              key: "shell",
              label: "Shell",
              fieldType: {
                type: "select",
                options: [
                  { value: "powershell", label: "PowerShell" },
                  { value: "cmd", label: "cmd" },
                ],
              },
              required: false,
              default: "powershell",
            },
          ],
        },
      ],
    };
    // An SSH-like schema whose Advanced `shell` field is a free-text field with
    // no default (matches the real core SSH schema).
    const SSH_WITH_SHELL: SettingsSchema = {
      groups: [
        {
          key: "connection",
          label: "Connection",
          fields: [{ key: "host", label: "Host", fieldType: { type: "text" }, required: true }],
        },
        {
          key: "advanced",
          label: "Advanced",
          fields: [
            {
              key: "shell",
              label: "Shell",
              fieldType: { type: "text" },
              required: false,
              placeholder: "/bin/bash",
            },
          ],
        },
      ],
    };

    const onChange = vi.fn();
    renderForm(LOCAL_SCHEMA, { shell: "powershell" }, onChange);
    // Switch to the SSH schema with settings that carry no `shell` value.
    renderForm(SSH_WITH_SHELL, {}, onChange);

    const shellInput = query("field-shell") as HTMLInputElement | null;
    expect(shellInput).toBeTruthy();
    expect(shellInput!.value).toBe("");
  });

  // Regression: on a connection-type switch the form calls `reset`
  // and previously set an `isResetting` flag, expecting the ensuing `watch`
  // emission to consume it. But when the parent hands a fresh `onChange`
  // identity on that same render, React tears the watch subscription down and
  // rebuilds it *around* the reset (cleanup runs before setup), so reset's
  // synchronous watch echo reaches no subscriber and the flag is never
  // consumed. It then swallowed the *next* genuine user edit — Save persisted
  // the stale value. The fix drops the sticky flag for a value-snapshot
  // comparison, so a real edit always propagates.
  it("propagates a genuine edit after a schema switch that drops the reset watch echo", () => {
    const SCHEMA_A: SettingsSchema = {
      groups: [
        {
          key: "ga",
          label: "A",
          fields: [{ key: "host", label: "Host", fieldType: { type: "text" }, required: false }],
        },
      ],
    };
    const SCHEMA_B: SettingsSchema = {
      groups: [
        {
          key: "gb",
          label: "B",
          fields: [{ key: "host", label: "Host", fieldType: { type: "text" }, required: false }],
        },
      ],
    };

    // First render subscribes with one onChange identity.
    renderForm(SCHEMA_A, { host: "x" }, vi.fn());
    // Switch schema *and* pass a fresh onChange identity, forcing the watch
    // subscription effect to re-run around the reset so the reset echo is lost.
    const onChange = vi.fn();
    renderForm(SCHEMA_B, { host: "x" }, onChange);

    const input = query("field-host") as HTMLInputElement;
    expect(input.value).toBe("x");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(input, "edited");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ host: "edited" }));
  });

  it("hides fields when visibility condition is not met", () => {
    renderForm(SSH_SCHEMA, { authMethod: "password", port: 22 }, vi.fn());
    // Password visible when authMethod = "password"
    expect(query("dynamic-field-password")).toBeTruthy();
    // Key path NOT visible when authMethod = "password"
    expect(query("dynamic-field-keyPath")).toBeNull();
  });

  it("updates conditional fields when the test bridge selects an option", async () => {
    // Regression: the auth-method dropdown is a react-hook-form Controller, whose
    // watched value drives `visibleWhen`. A bridge `select` must actually update
    // that value so dependent fields (keyPath) appear — i.e. it must drive the
    // migrated Radix Select the way a real user does. The live harness wraps
    // `select` in a retry (`wait`), so mirror that here; in a WebView one call
    // suffices, but Radix binds its portalled option handlers a tick after open.
    renderForm(SSH_SCHEMA, { authMethod: "password", port: 22 }, vi.fn());
    expect(query("dynamic-field-keyPath")).toBeNull();

    const deps: BridgeDeps = {
      root: container,
      readTerminal: () => undefined,
      scrollTerminal: () => false,
      getTerminalViewport: () => undefined,
      getActiveTabId: () => undefined,
      getState: () => ({}),
      sendTerminalInput: async () => false,
      resizeWindow: async () => {},
      screenshot: async () => "data:image/png;base64,AAAA",
      emitEvent: async () => {},
    };
    for (let i = 0; i < 3 && query("dynamic-field-keyPath") === null; i++) {
      await act(async () => {
        await dispatchCommand({ action: "select", testId: "field-authMethod", value: "key" }, deps);
      });
    }

    expect(query("dynamic-field-keyPath")).toBeTruthy();
    expect(query("dynamic-field-password")).toBeNull();
  });

  describe("visibleWhen against a default-on toggle", () => {
    const RECONNECT_SCHEMA: SettingsSchema = {
      groups: [
        {
          key: "advanced",
          label: "Advanced",
          fields: [
            {
              key: "autoReconnect",
              label: "Auto-Reconnect",
              fieldType: { type: "boolean" },
              required: false,
              default: true,
            },
            {
              key: "onReconnectCommand",
              label: "On-reconnect Command",
              fieldType: { type: "text" },
              required: false,
              visibleWhen: { field: "autoReconnect", equals: true },
            },
          ],
        },
      ],
    };

    it("shows the gated field when the saved config omits the default-on key", () => {
      renderForm(RECONNECT_SCHEMA, { host: "h" }, vi.fn());
      expect(query("dynamic-field-onReconnectCommand")).toBeTruthy();
    });

    it("hides the gated field when the key is explicitly off", () => {
      renderForm(RECONNECT_SCHEMA, { autoReconnect: false }, vi.fn());
      expect(query("dynamic-field-onReconnectCommand")).toBeNull();
    });
  });

  describe("SSH proxy rows gated on Proxy Type != none (#4888)", () => {
    const notNone = { field: "proxyType", equals: "none", negate: true };
    const PROXY_SCHEMA: SettingsSchema = {
      groups: [
        {
          key: "proxy",
          label: "Proxy",
          fields: [
            {
              key: "proxyType",
              label: "Proxy Type",
              fieldType: {
                type: "select",
                options: [
                  { value: "none", label: "None (direct)" },
                  { value: "socks5", label: "SOCKS5" },
                  { value: "socks4", label: "SOCKS4 / SOCKS4a" },
                ],
              },
              required: false,
              default: "none",
            },
            {
              key: "proxyHost",
              label: "Proxy Host",
              fieldType: { type: "text" },
              required: false,
              visibleWhen: notNone,
            },
            {
              key: "proxyPort",
              label: "Proxy Port",
              fieldType: { type: "port" },
              required: false,
              visibleWhen: notNone,
            },
            {
              key: "proxyUsername",
              label: "Proxy User",
              fieldType: { type: "text" },
              required: false,
              visibleWhen: notNone,
            },
            {
              key: "proxyPassword",
              label: "Proxy Password",
              fieldType: { type: "password" },
              required: false,
              visibleWhen: {
                ...notNone,
                allOf: [{ field: "proxyType", equals: "socks4", negate: true }],
              },
            },
          ],
        },
      ],
    };
    const ROWS = ["proxyHost", "proxyPort", "proxyUsername", "proxyPassword"];

    it("hides every proxy row with Proxy Type none", () => {
      renderForm(PROXY_SCHEMA, { proxyType: "none" }, vi.fn());
      expect(query("dynamic-field-proxyType")).toBeTruthy();
      for (const key of ROWS) expect(query(`dynamic-field-${key}`)).toBeNull();
    });

    it("hides them for a connection saved before the proxy existed", () => {
      // No `proxyType` key: the schema default `none` applies.
      renderForm(PROXY_SCHEMA, { host: "h" }, vi.fn());
      for (const key of ROWS) expect(query(`dynamic-field-${key}`)).toBeNull();
    });

    it("shows every proxy row for SOCKS5", () => {
      renderForm(PROXY_SCHEMA, { proxyType: "socks5" }, vi.fn());
      for (const key of ROWS) expect(query(`dynamic-field-${key}`)).toBeTruthy();
    });

    it("shows all but the password for SOCKS4", () => {
      renderForm(PROXY_SCHEMA, { proxyType: "socks4" }, vi.fn());
      for (const key of ROWS.slice(0, 3)) expect(query(`dynamic-field-${key}`)).toBeTruthy();
      expect(query("dynamic-field-proxyPassword")).toBeNull();
    });
  });

  it("hides entire group when all fields are hidden", () => {
    // Create a schema where the only group has all fields conditional
    const schema: SettingsSchema = {
      groups: [
        {
          key: "conditional",
          label: "Conditional",
          fields: [
            {
              key: "extra",
              label: "Extra",
              fieldType: { type: "text" },
              required: false,
              visibleWhen: { field: "mode", equals: "advanced" },
            },
          ],
        },
      ],
    };
    renderForm(schema, { mode: "basic" }, vi.fn());
    expect(query("form-group-conditional")).toBeNull();
  });

  it("calls onChange with updated settings when a field changes", () => {
    const onChange = vi.fn();
    renderForm(SSH_SCHEMA, { authMethod: "key", port: 22, host: "" }, onChange);
    const portInput = query("field-port") as HTMLInputElement;
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set;
    act(() => {
      nativeInputValueSetter?.call(portInput, "2222");
      portInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ port: 2222 }));
  });

  describe("host:port auto-extract on blur (PR #195 / #895)", () => {
    const setHostValue = (hostInput: HTMLInputElement, value: string) => {
      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      )?.set;
      nativeInputValueSetter?.call(hostInput, value);
      hostInput.dispatchEvent(new Event("input", { bubbles: true }));
    };

    it("splits an IPv4 host:port into host and port when the host field blurs", async () => {
      const onChange = vi.fn();
      await act(async () => {
        renderForm(SSH_SCHEMA, { authMethod: "key", port: 22, host: "" }, onChange);
      });
      const hostInput = query("field-host") as HTMLInputElement;
      await act(async () => {
        setHostValue(hostInput, "192.168.0.2:2222");
      });
      await act(async () => {
        hostInput.dispatchEvent(new Event("focusout", { bubbles: true }));
      });

      const portInput = query("field-port") as HTMLInputElement;
      expect(hostInput.value).toBe("192.168.0.2");
      expect(portInput.value).toBe("2222");
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ host: "192.168.0.2", port: 2222 })
      );
    });

    it("splits a bracketed IPv6 host:port into host and port on blur", async () => {
      const onChange = vi.fn();
      await act(async () => {
        renderForm(SSH_SCHEMA, { authMethod: "key", port: 22, host: "" }, onChange);
      });
      const hostInput = query("field-host") as HTMLInputElement;
      await act(async () => {
        setHostValue(hostInput, "[::1]:2022");
      });
      await act(async () => {
        hostInput.dispatchEvent(new Event("focusout", { bubbles: true }));
      });

      const portInput = query("field-port") as HTMLInputElement;
      expect(hostInput.value).toBe("::1");
      expect(portInput.value).toBe("2022");
    });

    it("leaves a bare hostname unchanged and keeps the existing port on blur", async () => {
      await act(async () => {
        renderForm(SSH_SCHEMA, { authMethod: "key", port: 22, host: "" }, vi.fn());
      });
      const hostInput = query("field-host") as HTMLInputElement;
      await act(async () => {
        setHostValue(hostInput, "example.com");
      });
      await act(async () => {
        hostInput.dispatchEvent(new Event("focusout", { bubbles: true }));
      });

      const portInput = query("field-port") as HTMLInputElement;
      expect(hostInput.value).toBe("example.com");
      expect(portInput.value).toBe("22");
    });

    it("leaves a bare IPv6 address intact on blur (no spurious split)", async () => {
      await act(async () => {
        renderForm(SSH_SCHEMA, { authMethod: "key", port: 22, host: "" }, vi.fn());
      });
      const hostInput = query("field-host") as HTMLInputElement;
      await act(async () => {
        setHostValue(hostInput, "::1");
      });
      await act(async () => {
        hostInput.dispatchEvent(new Event("focusout", { bubbles: true }));
      });

      const portInput = query("field-port") as HTMLInputElement;
      expect(hostInput.value).toBe("::1");
      expect(portInput.value).toBe("22");
    });

    it("does not split when the schema has no port field", async () => {
      // A schema with a host field but no sibling port must leave host untouched.
      const schema: SettingsSchema = {
        groups: [
          {
            key: "connection",
            label: "Connection",
            fields: [{ key: "host", label: "Host", fieldType: { type: "text" }, required: true }],
          },
        ],
      };
      await act(async () => {
        renderForm(schema, { host: "" }, vi.fn());
      });
      const hostInput = query("field-host") as HTMLInputElement;
      await act(async () => {
        setHostValue(hostInput, "192.168.0.2:2222");
      });
      await act(async () => {
        hostInput.dispatchEvent(new Event("focusout", { bubbles: true }));
      });

      expect(hostInput.value).toBe("192.168.0.2:2222");
    });

    // The SSH test schema plus a Username field (#9357).
    const SSH_WITH_USER: SettingsSchema = {
      groups: [
        {
          ...SSH_SCHEMA.groups[0],
          fields: [
            ...SSH_SCHEMA.groups[0].fields,
            { key: "username", label: "Username", fieldType: { type: "text" }, required: true },
          ],
        },
        ...SSH_SCHEMA.groups.slice(1),
      ],
    };

    const blurHostWith = async (value: string) => {
      const hostInput = query("field-host") as HTMLInputElement;
      await act(async () => {
        setHostValue(hostInput, value);
      });
      await act(async () => {
        hostInput.dispatchEvent(new Event("focusout", { bubbles: true }));
      });
      return hostInput;
    };

    it("splits user@host:port into Host, Port and an empty Username (#9357)", async () => {
      const onChange = vi.fn();
      await act(async () => {
        renderForm(
          SSH_WITH_USER,
          { authMethod: "key", port: 22, host: "", username: "" },
          onChange
        );
      });
      const hostInput = await blurHostWith("ops@db01:2222");

      expect(hostInput.value).toBe("db01");
      expect((query("field-port") as HTMLInputElement).value).toBe("2222");
      expect((query("field-username") as HTMLInputElement).value).toBe("ops");
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ host: "db01", port: 2222, username: "ops" })
      );
    });

    it("drops an ssh:// scheme from the Host (#9357)", async () => {
      await act(async () => {
        renderForm(SSH_WITH_USER, { authMethod: "key", port: 22, host: "", username: "" }, vi.fn());
      });
      const hostInput = await blurHostWith("ssh://ops@db01");

      expect(hostInput.value).toBe("db01");
      expect((query("field-port") as HTMLInputElement).value).toBe("22");
      expect((query("field-username") as HTMLInputElement).value).toBe("ops");
    });

    it("keeps a filled Username and says so under it (#9357)", async () => {
      await act(async () => {
        renderForm(
          SSH_WITH_USER,
          { authMethod: "key", port: 22, host: "", username: "root" },
          vi.fn()
        );
      });
      const hostInput = await blurHostWith("ops@db01");

      expect(hostInput.value).toBe("db01");
      expect((query("field-username") as HTMLInputElement).value).toBe("root");
      expect(query("field-username-kept-user")?.textContent).toBe(
        "Kept user root; the host you typed named ops."
      );
    });

    it("leaves a bad port in Host for the field's own check (#9357)", async () => {
      await act(async () => {
        renderForm(SSH_WITH_USER, { authMethod: "key", port: 22, host: "", username: "" }, vi.fn());
      });
      const hostInput = await blurHostWith("ops@db01:99999");

      expect(hostInput.value).toBe("ops@db01:99999");
      expect((query("field-username") as HTMLInputElement).value).toBe("");
    });
  });

  // A group flagged `collapsed` renders behind an expander, starting
  // closed, so a basic SSH connection shows only the essential groups.
  describe("progressive disclosure of collapsed groups", () => {
    const COLLAPSIBLE_SCHEMA: SettingsSchema = {
      groups: [
        {
          key: "connection",
          label: "Connection",
          fields: [{ key: "host", label: "Host", fieldType: { type: "text" }, required: true }],
        },
        {
          key: "advanced",
          label: "Advanced",
          collapsed: true,
          fields: [
            { key: "shell", label: "Shell", fieldType: { type: "text" }, required: false },
            {
              key: "connectTimeoutSecs",
              label: "Connect Timeout (s)",
              fieldType: { type: "number", min: 1, max: 300 },
              required: false,
            },
          ],
        },
      ],
    };

    it("renders an accessible expander, collapsed by default, for a collapsed group", () => {
      renderForm(COLLAPSIBLE_SCHEMA, { host: "h" }, vi.fn());
      // Essential group has no toggle — it stays a static heading.
      expect(query("form-group-connection-toggle")).toBeNull();
      const toggle = query("form-group-advanced-toggle") as HTMLButtonElement;
      expect(toggle).toBeTruthy();
      expect(toggle.tagName).toBe("BUTTON");
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      // aria-controls points at the (currently hidden) content region.
      const content = query("form-group-advanced-content") as HTMLElement;
      expect(toggle.getAttribute("aria-controls")).toBe(content.id);
      expect(content.hasAttribute("hidden")).toBe(true);
    });

    it("keeps collapsed fields mounted so their values/validation persist", () => {
      // Even collapsed, the fields are in the DOM (hidden), never unregistered.
      renderForm(COLLAPSIBLE_SCHEMA, { host: "h", shell: "/bin/zsh" }, vi.fn());
      const shellInput = query("field-shell") as HTMLInputElement;
      expect(shellInput).toBeTruthy();
      expect(shellInput.value).toBe("/bin/zsh");
    });

    it("expands the group when the header button is clicked", () => {
      renderForm(COLLAPSIBLE_SCHEMA, { host: "h" }, vi.fn());
      const toggle = query("form-group-advanced-toggle") as HTMLButtonElement;
      const content = query("form-group-advanced-content") as HTMLElement;
      expect(content.hasAttribute("hidden")).toBe(true);
      act(() => {
        toggle.click();
      });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(content.hasAttribute("hidden")).toBe(false);
    });

    it("does not collapse groups that omit the flag", () => {
      renderForm(SSH_SCHEMA, { authMethod: "key", port: 22 }, vi.fn());
      expect(query("form-group-connection-toggle")).toBeNull();
      expect(query("form-group-authentication-toggle")).toBeNull();
      expect(query("form-group-connection")).toBeTruthy();
      expect(query("form-group-authentication")).toBeTruthy();
    });
  });

  it("renders empty schema without errors", () => {
    renderForm({ groups: [] }, {}, vi.fn());
    expect(query("connection-settings-form")).toBeTruthy();
    expect(queryAll("[data-testid^='form-group-']").length).toBe(0);
  });

  /** The connection's own saved secrets (#6965), with spies for the row actions. */
  function ownSecrets(stored: string[], cleared: string[] = []) {
    return { stored, cleared, onClear: vi.fn(), onUndo: vi.fn() };
  }

  const OWN_SECRET_SCHEMA: SettingsSchema = {
    groups: [
      {
        key: "auth",
        label: "Auth",
        fields: [
          {
            key: "password",
            label: "Password",
            fieldType: { type: "password" },
            required: false,
          },
          { key: "keyPath", label: "Key path", fieldType: { type: "text" }, required: false },
          {
            key: "sshPassword",
            label: "SSH Password",
            fieldType: { type: "password" },
            required: false,
          },
          {
            key: "savePassword",
            label: "Save credentials",
            fieldType: { type: "boolean" },
            required: false,
          },
        ],
      },
    ],
  };

  it("shows the saved password with Clear under the empty password field (#6965)", () => {
    const own = ownSecrets(["password"]);
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={OWN_SECRET_SCHEMA}
          settings={{ savePassword: true }}
          onChange={vi.fn()}
          storedConnectionSecrets={own}
        />
      );
    });
    expect(query("field-password-secret-saved")?.textContent).toBe("Password saved");
    expect(query("field-keyPath-stored-secret")).toBeNull();
    act(() => (query("field-password-secret-clear") as HTMLButtonElement).click());
    expect(own.onClear).toHaveBeenCalledWith("password");
  });

  it("shows a cleared saved password with Undo (#6965)", () => {
    const own = ownSecrets(["password"], ["password"]);
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={OWN_SECRET_SCHEMA}
          settings={{ savePassword: true }}
          onChange={vi.fn()}
          storedConnectionSecrets={own}
        />
      );
    });
    expect(query("field-password-secret-cleared")?.textContent).toBe(
      "Saved password will be removed on save"
    );
    act(() => (query("field-password-secret-undo") as HTMLButtonElement).click());
    expect(own.onUndo).toHaveBeenCalledWith("password");
  });

  it("shows the saved key passphrase under the key path, even with a path set (#6965)", () => {
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={OWN_SECRET_SCHEMA}
          settings={{ keyPath: "~/.ssh/id_ed25519", savePassword: true }}
          onChange={vi.fn()}
          storedConnectionSecrets={ownSecrets(["keyPassphrase"])}
        />
      );
    });
    expect(query("field-keyPath-secret-saved")?.textContent).toBe("Key passphrase saved");
    expect(query("field-password-stored-secret")).toBeNull();
  });

  it("keeps the connection's own secrets apart from the other stored secrets (#4431, #6965)", () => {
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={OWN_SECRET_SCHEMA}
          settings={{}}
          onChange={vi.fn()}
          storedConnectionSecrets={ownSecrets(["password"])}
          storedFieldSecrets={ownSecrets(["sshPassword", "password"])}
        />
      );
    });
    expect(query("field-password-secret-saved")?.textContent).toBe("Password saved");
    expect(query("field-sshPassword-secret-saved")?.textContent).toBe("Saved");
  });

  it("hides the saved-password row once a new password is typed (#6965)", () => {
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={OWN_SECRET_SCHEMA}
          settings={{ password: "typed", savePassword: true }}
          onChange={vi.fn()}
          storedConnectionSecrets={ownSecrets(["password"])}
        />
      );
    });
    expect(query("field-password-stored-secret")).toBeNull();
  });

  it("says in place that unticking Save credentials removes the saved password, and Undo re-ticks (#6978)", async () => {
    const onChange = vi.fn();
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={OWN_SECRET_SCHEMA}
          settings={{ savePassword: false }}
          onChange={onChange}
          storedConnectionSecrets={ownSecrets(["password"])}
          savedWithSaveCredentials
        />
      );
    });
    expect(query("field-password-secret-cleared")?.textContent).toBe(
      "Saved password will be removed on save"
    );
    await act(async () => (query("field-password-secret-undo") as HTMLButtonElement).click());
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ savePassword: true }));
    expect(query("field-password-secret-saved")).toBeTruthy();
  });

  it("does not read an unticked box as a removal for a record saved without it (#6978)", () => {
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={OWN_SECRET_SCHEMA}
          settings={{ savePassword: false }}
          onChange={vi.fn()}
          storedConnectionSecrets={ownSecrets(["password"])}
        />
      );
    });
    expect(query("field-password-secret-saved")).toBeTruthy();
  });

  it("shows validation error for invalid port", async () => {
    await act(async () => {
      renderForm(SSH_SCHEMA, { authMethod: "key", port: 22, host: "h" }, vi.fn());
    });
    const portInput = query("field-port") as HTMLInputElement;
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set;
    await act(async () => {
      nativeInputValueSetter?.call(portInput, "0");
      portInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Shown once the user leaves the edited field (#5909), not while typing.
    expect(query("field-port-error")).toBeNull();
    await act(async () => {
      portInput.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(query("field-port-error")).toBeTruthy();
  });

  it("clears validation error when field becomes valid", async () => {
    await act(async () => {
      renderForm(SSH_SCHEMA, { authMethod: "key", port: 22, host: "" }, vi.fn());
    });
    const hostInput = query("field-host") as HTMLInputElement;
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set;

    // Trigger error
    await act(async () => {
      nativeInputValueSetter?.call(hostInput, "");
      hostInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // Fix the value
    await act(async () => {
      nativeInputValueSetter?.call(hostInput, "fixed-host");
      hostInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(query("field-host-error")).toBeNull();
  });
});

describe("ConnectionSettingsForm leadNote (#5560)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders the note once, under the first shown group's heading", () => {
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={SSH_SCHEMA}
          settings={{ host: "", port: 22, authMethod: "key" }}
          onChange={() => {}}
          leadNote={<p data-testid="lead-note">note</p>}
        />
      );
    });
    expect(queryAll("lead-note")).toHaveLength(1);
    const first = query("form-group-connection")!;
    // The note is the section's description, inside its header (#5641): it
    // never sits between the header and the first field's label.
    const header = first.querySelector(".settings-panel__category-header")!;
    expect(header.querySelector("h3")).toBeTruthy();
    expect(header.contains(query("lead-note"))).toBe(true);
    expect(header.nextElementSibling?.classList.contains("settings-form__field")).toBe(true);
  });

  it("goes to the next group when the first has no shown fields", () => {
    const schema: SettingsSchema = {
      groups: [{ key: "empty", label: "Empty", fields: [] }, ...SSH_SCHEMA.groups],
    };
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={schema}
          settings={{ host: "", port: 22, authMethod: "key" }}
          onChange={() => {}}
          leadNote={<p data-testid="lead-note">note</p>}
        />
      );
    });
    expect(queryAll("lead-note")).toHaveLength(1);
    expect(query("form-group-connection")!.contains(query("lead-note"))).toBe(true);
  });
});

describe("ConnectionSettingsForm leadNote placement by ${VAR} fields (#6321)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  // The local shell's shape: a Shell select (no `${VAR}`) leads the group, the
  // fields that expand `${VAR}` follow it.
  const LOCAL_SCHEMA: SettingsSchema = {
    groups: [
      {
        key: "shell",
        label: "Shell",
        fields: [
          {
            key: "shell",
            label: "Shell",
            fieldType: {
              type: "select",
              options: [
                { value: "zsh", label: "zsh" },
                { value: "custom", label: "Custom..." },
              ],
            },
            required: true,
          },
          {
            key: "customShellPath",
            label: "Shell executable path",
            fieldType: { type: "text" },
            required: false,
            supportsEnvExpansion: true,
            visibleWhen: { field: "shell", equals: "custom" },
          },
          {
            key: "startingDirectory",
            label: "Starting directory",
            fieldType: { type: "text" },
            required: false,
            supportsEnvExpansion: true,
          },
          {
            key: "initialCommand",
            label: "Initial command",
            fieldType: { type: "text" },
            required: false,
            supportsEnvExpansion: true,
          },
        ],
      },
    ],
  } as SettingsSchema;

  function render(schema: SettingsSchema, settings: Record<string, unknown>) {
    act(() => {
      root.render(
        <ConnectionSettingsForm
          schema={schema}
          settings={settings}
          onChange={() => {}}
          leadNote={<p data-testid="lead-note">note</p>}
        />
      );
    });
  }

  const follows = (a: Element, b: Element) =>
    (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

  it("sits after the first shown ${VAR} field, not under the Shell select's header", () => {
    render(LOCAL_SCHEMA, { shell: "zsh" });
    expect(queryAll("lead-note")).toHaveLength(1);
    const note = query("lead-note")!;
    // Not above the Shell select it cannot apply to.
    expect(follows(query("dynamic-field-shell")!, note)).toBe(true);
    const startDir = query("dynamic-field-startingDirectory")!;
    const initial = query("dynamic-field-initialCommand")!;
    expect(follows(startDir, note)).toBe(true);
    expect(follows(note, initial)).toBe(true);
    // Inside the field it belongs to, not loose before the next label (#6342).
    expect(startDir.contains(note)).toBe(true);
    expect(initial.contains(note)).toBe(false);
  });

  it("follows the custom shell path when that is the first shown ${VAR} field", () => {
    render(LOCAL_SCHEMA, { shell: "custom" });
    expect(queryAll("lead-note")).toHaveLength(1);
    const note = query("lead-note")!;
    expect(follows(query("dynamic-field-customShellPath")!, note)).toBe(true);
    expect(follows(note, query("dynamic-field-startingDirectory")!)).toBe(true);
  });

  it("stays in the group header when a ${VAR} field leads its group", () => {
    const schema = {
      groups: [{ ...LOCAL_SCHEMA.groups[0], fields: LOCAL_SCHEMA.groups[0].fields.slice(2) }],
    } as SettingsSchema;
    render(schema, {});
    const header = query("form-group-shell")!.querySelector(".settings-panel__category-header")!;
    expect(header.contains(query("lead-note"))).toBe(true);
  });
});
