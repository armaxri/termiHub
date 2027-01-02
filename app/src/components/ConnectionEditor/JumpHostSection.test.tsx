import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { JumpHostConfig } from "@/types/connection";
import type { SettingsSchema } from "@/types/schema";
import { JumpHostSection } from "./JumpHostSection";
import { withTooltip } from "@/test/tooltip";

// A minimal SSH connection schema mirroring the real backend shape (field keys
// and types are what matter): the jump-host inline fields are sourced from it so
// the hop editor and the primary connection form render the same fields.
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
        { key: "username", label: "Username", fieldType: { type: "text" }, required: true },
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
              { value: "key", label: "SSH Key" },
              { value: "password", label: "Password" },
              { value: "agent", label: "SSH Agent" },
            ],
          },
          required: true,
          default: "key",
        },
        {
          key: "password",
          label: "Password",
          fieldType: { type: "password" },
          required: false,
          visibleWhen: { field: "authMethod", equals: "password" },
        },
        {
          key: "keyPath",
          label: "Key Path",
          fieldType: { type: "filePath", kind: "file" },
          required: false,
          visibleWhen: { field: "authMethod", equals: "key" },
        },
      ],
    },
  ],
};

// Mock the heavy KeyPathInput (pulls in SSH key validation / fs APIs). Honor the
// passed testIdPrefix so per-hop key-path fields stay addressable.
vi.mock("@/components/Settings/KeyPathInput", () => ({
  KeyPathInput: ({
    value,
    onChange,
    placeholder,
    testIdPrefix,
  }: {
    value: string;
    onChange: (v: string) => void;
    placeholder?: string;
    testIdPrefix?: string;
  }) => (
    <input
      data-testid={testIdPrefix}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
    />
  ),
}));

vi.mock("@/components/PasswordInput/PasswordInput", () => ({
  PasswordInput: ({
    value,
    onChange,
    placeholder,
    "data-testid": testId,
  }: {
    value: string;
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
    placeholder?: string;
    "data-testid"?: string;
  }) => (
    <input
      type="password"
      data-testid={testId}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
    />
  ),
}));

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function render(
  value: JumpHostConfig[] | undefined,
  onChange: (hops: JumpHostConfig[] | undefined) => void,
  opts: {
    targetHost?: string;
    errors?: string[];
    fieldErrors?: Record<string, string>;
    showAllErrors?: boolean;
    warnings?: string[];
    savedConnections?: { id: string; label: string }[];
    sshSchema?: SettingsSchema;
  } = {}
) {
  act(() => {
    root.render(
      withTooltip(
        <JumpHostSection
          value={value}
          targetHost={opts.targetHost ?? "target.internal"}
          onChange={onChange}
          savedConnections={opts.savedConnections}
          sshSchema={opts.sshSchema ?? SSH_SCHEMA}
          errors={opts.errors}
          fieldErrors={opts.fieldErrors}
          showAllErrors={opts.showAllErrors}
          warnings={opts.warnings}
        />
      )
    );
  });
}

/** Set a value on a React-controlled <input> and fire the native input event. */
function setValue(el: HTMLInputElement, value: string, event = "input") {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event(event, { bubbles: true }));
  });
}

/**
 * Select an option in a shared {@link Select} (Radix) primitive addressed by
 * its trigger test id. Opens via the keyboard path (mirrors ui/Select.test.tsx,
 * which avoids the pointer-capture jsdom gap), then clicks the option whose text
 * matches `label`.
 */
function selectOption(triggerTestId: string, label: string) {
  const trigger = query(triggerTestId) as HTMLButtonElement;
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const option = Array.from(document.querySelectorAll('[role="option"]')).find((o) =>
    o.textContent?.includes(label)
  ) as HTMLElement | undefined;
  act(() => {
    option?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

const HOP: JumpHostConfig = {
  host: "bastion.example.com",
  port: 2222,
  username: "admin",
  authMethod: "key",
  keyPath: "~/.ssh/bastion",
};

const HOP2: JumpHostConfig = {
  host: "internal-bastion",
  port: 22,
  username: "ops",
  authMethod: "agent",
};

describe("JumpHostSection", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is disabled with no inline fields when value is empty", () => {
    render(undefined, vi.fn());
    const toggle = query("jump-host-enabled");
    // The shared Toggle switch (#10249), like every other on/off field.
    expect(toggle?.getAttribute("role")).toBe("switch");
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    expect(query("jump-host-host-0")).toBeNull();
  });

  it("enabling emits a default single inline hop", () => {
    const onChange = vi.fn();
    render(undefined, onChange);
    act(() => {
      (query("jump-host-enabled") as HTMLInputElement).click();
    });
    expect(onChange).toHaveBeenCalledWith([
      { host: "", port: 22, username: "", authMethod: "key" },
    ]);
  });

  it("renders the inline fields populated from the hop", () => {
    render([HOP], vi.fn());
    expect((query("jump-host-host-0") as HTMLInputElement).value).toBe("bastion.example.com");
    expect((query("jump-host-port-0") as HTMLInputElement).value).toBe("2222");
    expect((query("jump-host-username-0") as HTMLInputElement).value).toBe("admin");
    expect(query("jump-host-auth-method-0")?.getAttribute("data-value")).toBe("key");
    expect(query("jump-host-key-path-0")).toBeTruthy();
    expect(query("jump-host-password-0")).toBeNull();
  });

  // ── A lone hop stays distinct from the target's fields (#6477) ──────

  /** The visible label text of the field whose control has test id `testId`. */
  function labelFor(testId: string): string {
    // The DynamicField wrapper holds the label; the (mocked) password input
    // carries no id, so read the label from the wrapper rather than `for=`.
    const label = query(`dynamic-${testId}`)?.querySelector("label");
    return label?.textContent ?? "";
  }

  it("wraps a lone hop in a titled, removable 'Jump host' group", () => {
    const onChange = vi.fn();
    render([HOP], onChange);
    const card = query("jump-host-card-0");
    expect(card).toBeTruthy();
    expect(card?.getAttribute("role")).toBe("group");
    const title = query("jump-host-card-title-0");
    expect(title?.textContent).toBe("Jump host");
    expect(card?.getAttribute("aria-labelledby")).toBe(title?.id);
    // The fields sit inside the card.
    expect(card?.contains(query("jump-host-host-0"))).toBe(true);
    // Removing the only hop turns jump hosts off.
    act(() => {
      (query("jump-host-remove-0") as HTMLButtonElement).click();
    });
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it("names a lone hop in every field label (Jump host password, …)", () => {
    render([{ ...HOP, authMethod: "password" }], vi.fn());
    expect(labelFor("jump-host-host-0")).toContain("Jump host address");
    expect(labelFor("jump-host-username-0")).toContain("Jump host username");
    expect(labelFor("jump-host-password-0")).toContain("Jump host password");
    expect(labelFor("jump-host-connect-timeout-0")).toContain("Jump host connect timeout");
    expect(container.textContent).toContain("Jump host authentication method");
  });

  it("names each hop of a chain in its field labels (Hop 2 password)", () => {
    render([HOP, { ...HOP2, authMethod: "password" }], vi.fn());
    expect(labelFor("jump-host-username-0")).toContain("Hop 1 username");
    expect(labelFor("jump-host-password-1")).toContain("Hop 2 password");
  });

  it("keeps an acronym's case in a prefixed label", () => {
    render([HOP], vi.fn(), {
      sshSchema: {
        groups: [
          {
            key: "connection",
            label: "Connection",
            fields: [
              { key: "username", label: "SSH user", fieldType: { type: "text" }, required: false },
            ],
          },
        ],
      },
    });
    expect(labelFor("jump-host-username-0")).toContain("Jump host SSH user");
  });

  it("orders the section: path, hops, plain help, then 'Add another hop'", () => {
    render([HOP], vi.fn());
    const order = ["jump-host-path", "jump-host-card-0", "jump-host-hint", "jump-host-add-hop"].map(
      (id) => query(id) as HTMLElement
    );
    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }
  });

  it("explains jump hosts in plain words and keeps the OpenSSH jargon behind its help", () => {
    render([HOP], vi.fn());
    const hint = query("jump-host-hint")?.textContent ?? "";
    expect(hint).toContain("signs in to the jump host first");
    expect(hint).toContain("TCP forwarding");
    expect(hint).not.toContain("ProxyJump");
    expect(hint).not.toContain("outermost");
    // The app's one "?" help (#9447), not a hand-built dotted term.
    const help = query("jump-host-hint-openssh") as HTMLButtonElement;
    expect(help.getAttribute("aria-label")).toBe("More about the OpenSSH equivalent");
    act(() => {
      help.click();
    });
    const tip = document.querySelector('[data-testid="jump-host-hint-openssh-content"]');
    expect(tip?.textContent).toContain("ProxyJump");
  });

  it("titles the section in sentence case", () => {
    render(undefined, vi.fn());
    expect(container.querySelector("h3")?.textContent).toBe("Jump host");
  });

  it("renders the inline fields via the shared schema-driven DynamicField", () => {
    render([HOP], vi.fn());
    // Each hop field is rendered through DynamicField (wrapper testid), proving
    // the hop editor is schema-driven rather than hand-rolled.
    expect(query("dynamic-jump-host-host-0")).toBeTruthy();
    expect(query("dynamic-jump-host-auth-method-0")).toBeTruthy();
    expect(query("dynamic-jump-host-connect-timeout-0")).toBeTruthy();
  });

  it("drives its fields from the SSH schema (a schema-only field appears)", () => {
    // A schema carrying an extra field must surface it in the hop editor — the
    // form follows the schema, so there is no hardcoded field list to drift.
    const withExtra: SettingsSchema = {
      groups: [
        {
          key: "connection",
          label: "Connection",
          fields: [
            { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
            { key: "username", label: "Username", fieldType: { type: "text" }, required: true },
          ],
        },
      ],
    };
    render([HOP], vi.fn(), { sshSchema: withExtra });
    expect(query("jump-host-host-0")).toBeTruthy();
    expect(query("jump-host-username-0")).toBeTruthy();
    // Fields absent from this schema are not rendered (no bespoke fallback list).
    expect(query("jump-host-port-0")).toBeNull();
  });

  it("editing the host merges into the existing hop", () => {
    const onChange = vi.fn();
    render([HOP], onChange);
    setValue(query("jump-host-host-0") as HTMLInputElement, "edge.example.com");
    expect(onChange).toHaveBeenCalledWith([{ ...HOP, host: "edge.example.com" }]);
  });

  it("editing the port merges the parsed number into the hop (#1444)", () => {
    const onChange = vi.fn();
    render([HOP], onChange);
    setValue(query("jump-host-port-0") as HTMLInputElement, "2200");
    expect(onChange).toHaveBeenCalledWith([{ ...HOP, port: 2200 }]);
  });

  it("clearing the port keeps it blank instead of coercing to a default (#1444)", () => {
    const onChange = vi.fn();
    render([HOP], onChange);
    setValue(query("jump-host-port-0") as HTMLInputElement, "");
    expect(onChange).toHaveBeenCalledWith([{ ...HOP, port: "" }]);
  });

  it("shows the password field for password auth and hides the key path", () => {
    render([{ ...HOP, authMethod: "password" }], vi.fn());
    expect(query("jump-host-password-0")).toBeTruthy();
    expect(query("jump-host-key-path-0")).toBeNull();
  });

  it("agent auth hides both key path and password", () => {
    render([{ ...HOP, authMethod: "agent" }], vi.fn());
    expect(query("jump-host-key-path-0")).toBeNull();
    expect(query("jump-host-password-0")).toBeNull();
  });

  it("switching auth method merges into the hop", () => {
    const onChange = vi.fn();
    render([HOP], onChange);
    selectOption("jump-host-auth-method-0", "Password");
    expect(onChange).toHaveBeenCalledWith([{ ...HOP, authMethod: "password" }]);
  });

  it("renders the per-hop connect timeout populated from the hop", () => {
    render([{ ...HOP, connectTimeoutSecs: 45 }], vi.fn());
    expect((query("jump-host-connect-timeout-0") as HTMLInputElement).value).toBe("45");
  });

  it("shows an empty connect timeout when unset", () => {
    render([HOP], vi.fn());
    expect((query("jump-host-connect-timeout-0") as HTMLInputElement).value).toBe("");
  });

  it("editing the connect timeout merges a number into the hop", () => {
    const onChange = vi.fn();
    render([HOP], onChange);
    setValue(query("jump-host-connect-timeout-0") as HTMLInputElement, "60");
    expect(onChange).toHaveBeenCalledWith([{ ...HOP, connectTimeoutSecs: 60 }]);
  });

  it("clearing the connect timeout resets it to undefined (default)", () => {
    const onChange = vi.fn();
    render([{ ...HOP, connectTimeoutSecs: 45 }], onChange);
    setValue(query("jump-host-connect-timeout-0") as HTMLInputElement, "");
    expect(onChange).toHaveBeenCalledWith([{ ...HOP, connectTimeoutSecs: undefined }]);
  });

  it("disabling clears the jump-host config", () => {
    const onChange = vi.fn();
    render([HOP], onChange);
    act(() => {
      (query("jump-host-enabled") as HTMLInputElement).click();
    });
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it("shows the connection path with the target host", () => {
    render([HOP], vi.fn(), { targetHost: "app-server.internal" });
    const path = query("jump-host-path");
    expect(path?.textContent).toContain("bastion.example.com");
    expect(path?.textContent).toContain("app-server.internal");
  });

  // ── Multi-hop ──────────────────────────────────────────────────────

  it("appends a default hop when 'Add another hop' is clicked", () => {
    const onChange = vi.fn();
    render([HOP], onChange);
    act(() => {
      (query("jump-host-add-hop") as HTMLButtonElement).click();
    });
    expect(onChange).toHaveBeenCalledWith([
      HOP,
      { host: "", port: 22, username: "", authMethod: "key" },
    ]);
  });

  it("renders numbered, removable cards for multiple hops", () => {
    render([HOP, HOP2], vi.fn());
    expect(query("jump-host-card-0")).toBeTruthy();
    expect(query("jump-host-card-1")).toBeTruthy();
    expect((query("jump-host-host-1") as HTMLInputElement).value).toBe("internal-bastion");
    expect(query("jump-host-card-0")?.textContent).toContain("outermost");
    expect(query("jump-host-card-1")?.textContent).toContain("innermost");
  });

  it("removing a hop drops it from the chain", () => {
    const onChange = vi.fn();
    render([HOP, HOP2], onChange);
    act(() => {
      (query("jump-host-remove-1") as HTMLButtonElement).click();
    });
    expect(onChange).toHaveBeenCalledWith([HOP]);
  });

  it("editing a second hop merges into the right entry", () => {
    const onChange = vi.fn();
    render([HOP, HOP2], onChange);
    setValue(query("jump-host-username-1") as HTMLInputElement, "deployer");
    expect(onChange).toHaveBeenCalledWith([HOP, { ...HOP2, username: "deployer" }]);
  });

  it("shows the full chain in the connection path", () => {
    render([HOP, HOP2], vi.fn(), { targetHost: "db-server" });
    const path = query("jump-host-path")?.textContent ?? "";
    expect(path).toContain("bastion.example.com");
    expect(path).toContain("internal-bastion");
    expect(path).toContain("db-server");
  });

  // ── Validation display ─────────────────────────────────────────────

  it("renders chain-level errors when provided", () => {
    render([{ ...HOP, connectionId: "gone" }], vi.fn(), {
      errors: ["Jump host: referenced connection not found."],
    });
    const errors = query("jump-host-errors");
    expect(errors).toBeTruthy();
    expect(errors?.textContent).toContain("referenced connection not found");
  });

  it("holds a hop field's error back until the user tries to save (#8885)", () => {
    const fieldErrors = { "0.host": "Address is required" };
    render([{ ...HOP, host: "" }], vi.fn(), { fieldErrors });
    expect(query("jump-host-host-0-error")).toBeNull();
    expect(query("jump-host-host-0")?.getAttribute("aria-invalid")).not.toBe("true");

    render([{ ...HOP, host: "" }], vi.fn(), { fieldErrors, showAllErrors: true });
    expect(query("jump-host-host-0-error")?.textContent).toContain("Address is required");
    expect(query("jump-host-host-0")?.getAttribute("aria-invalid")).toBe("true");
    // A field's problem is said under the field, not in the section's list.
    expect(query("jump-host-errors")).toBeNull();
  });

  it("marks only the hop the error belongs to (#8885)", () => {
    render([HOP, { ...HOP, username: "" }], vi.fn(), {
      fieldErrors: { "1.username": "Username is required" },
      showAllErrors: true,
    });
    expect(query("jump-host-username-0")?.getAttribute("aria-invalid")).not.toBe("true");
    expect(query("jump-host-username-1")?.getAttribute("aria-invalid")).toBe("true");
  });

  it("renders advisory warnings when provided", () => {
    render([HOP], vi.fn(), {
      warnings: ["Chain has 6 hops. Deep chains may add connection latency."],
    });
    expect(query("jump-host-warning")?.textContent).toContain("Deep chains");
    // A warning is not an error block.
    expect(query("jump-host-errors")).toBeNull();
  });

  // ── Source toggle: saved-connection reference vs inline (#940) ──────

  const OPTIONS = [
    { id: "Work/edge", label: "Work / edge" },
    { id: "Work/bastion", label: "Work / bastion" },
  ];

  it("defaults a fresh hop to inline mode with the inline fields shown", () => {
    render([HOP], vi.fn(), { savedConnections: OPTIONS });
    expect(
      (query("jump-host-source-inline-0") as HTMLButtonElement).getAttribute("aria-checked")
    ).toBe("true");
    expect(query("jump-host-host-0")).toBeTruthy();
    expect(query("jump-host-connection-0")).toBeNull();
  });

  it("switching to saved mode selects the first connection and clears inline host/username", () => {
    const onChange = vi.fn();
    render([HOP], onChange, { savedConnections: OPTIONS });
    act(() => {
      (query("jump-host-source-saved-0") as HTMLButtonElement).click();
    });
    expect(onChange).toHaveBeenCalledWith([
      { ...HOP, connectionId: "Work/edge", host: "", username: "" },
    ]);
  });

  it("disables the saved option when there are no SSH connections to reference", () => {
    render([HOP], vi.fn(), { savedConnections: [] });
    expect((query("jump-host-source-saved-0") as HTMLButtonElement).disabled).toBe(true);
  });

  it("renders the dropdown (not inline fields) for a saved-connection hop", () => {
    render([{ ...HOP, connectionId: "Work/bastion" }], vi.fn(), { savedConnections: OPTIONS });
    const select = query("jump-host-connection-0");
    expect(select).toBeTruthy();
    expect(select?.getAttribute("data-value")).toBe("Work/bastion");
    expect(query("jump-host-host-0")).toBeNull();
  });

  it("picking a different connection updates connectionId", () => {
    const onChange = vi.fn();
    render([{ ...HOP, connectionId: "Work/bastion" }], onChange, { savedConnections: OPTIONS });
    selectOption("jump-host-connection-0", "Work / edge");
    expect(onChange).toHaveBeenCalledWith([{ ...HOP, connectionId: "Work/edge" }]);
  });

  it("switching back to inline clears the connectionId", () => {
    const onChange = vi.fn();
    render([{ ...HOP, connectionId: "Work/bastion" }], onChange, { savedConnections: OPTIONS });
    act(() => {
      (query("jump-host-source-inline-0") as HTMLButtonElement).click();
    });
    expect(onChange).toHaveBeenCalledWith([{ ...HOP, connectionId: undefined }]);
  });

  it("shows a 'not found' option for a reference whose connection is gone", () => {
    render([{ ...HOP, connectionId: "deleted-id" }], vi.fn(), { savedConnections: OPTIONS });
    // The Select trigger renders the selected item's label, which for a missing
    // reference is the synthesized "<id> (not found)" entry.
    const select = query("jump-host-connection-0");
    expect(select?.textContent).toContain("not found");
  });
});
