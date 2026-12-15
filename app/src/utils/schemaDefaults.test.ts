import { describe, it, expect } from "vitest";
import type { SettingsSchema, SettingsField } from "@/types/schema";
import {
  buildDefaults,
  isFieldVisible,
  findPasswordPromptInfo,
  findKeyPassphrasePromptInfo,
  filterRuntimeOptions,
  filterCredentialFields,
  withSchemaDefaults,
  interpolateSettings,
} from "./schemaDefaults";

function textField(key: string, opts: Partial<SettingsField> = {}): SettingsField {
  return {
    key,
    label: key,
    fieldType: { type: "text" },
    required: false,
    ...opts,
  };
}

function passwordField(key: string, opts: Partial<SettingsField> = {}): SettingsField {
  return {
    key,
    label: key,
    fieldType: { type: "password" },
    required: false,
    ...opts,
  };
}

const SSH_LIKE_SCHEMA: SettingsSchema = {
  groups: [
    {
      key: "connection",
      label: "Connection",
      fields: [
        textField("host", { required: true, placeholder: "example.com" }),
        {
          key: "port",
          label: "Port",
          fieldType: { type: "port" },
          required: true,
          default: 22,
        },
        textField("username", { required: true }),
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
              { value: "agent", label: "SSH Agent" },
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
        passwordField("password", {
          visibleWhen: { field: "authMethod", equals: "password" },
        }),
      ],
    },
  ],
};

const DOCKER_LIKE_SCHEMA: SettingsSchema = {
  groups: [
    {
      key: "container",
      label: "Container",
      fields: [
        textField("image", { required: true, default: "ubuntu:22.04" }),
        {
          key: "envVars",
          label: "Environment Variables",
          fieldType: { type: "keyValueList" },
          required: false,
        },
        {
          key: "volumes",
          label: "Volumes",
          fieldType: {
            type: "objectList",
            fields: [
              textField("hostPath"),
              textField("containerPath"),
              {
                key: "readOnly",
                label: "Read Only",
                fieldType: { type: "boolean" },
                required: false,
                default: false,
              },
            ],
          },
          required: false,
        },
        {
          key: "removeOnExit",
          label: "Remove on Exit",
          fieldType: { type: "boolean" },
          required: false,
          default: true,
        },
      ],
    },
  ],
};

describe("buildDefaults", () => {
  it("extracts default values from schema fields", () => {
    const defaults = buildDefaults(SSH_LIKE_SCHEMA);
    expect(defaults).toEqual({
      port: 22,
      authMethod: "key",
    });
  });

  it("provides empty arrays for keyValueList and objectList fields", () => {
    const defaults = buildDefaults(DOCKER_LIKE_SCHEMA);
    expect(defaults).toEqual({
      image: "ubuntu:22.04",
      envVars: [],
      volumes: [],
      removeOnExit: true,
    });
  });

  it("returns empty object for schema with no defaults", () => {
    const schema: SettingsSchema = {
      groups: [
        {
          key: "basic",
          label: "Basic",
          fields: [textField("host"), textField("port")],
        },
      ],
    };
    expect(buildDefaults(schema)).toEqual({});
  });

  it("handles empty schema", () => {
    expect(buildDefaults({ groups: [] })).toEqual({});
  });
});

describe("isFieldVisible", () => {
  it("returns true for fields without visibleWhen", () => {
    const field = textField("host");
    expect(isFieldVisible(field, {})).toBe(true);
  });

  it("returns true when condition is met", () => {
    const field = passwordField("password", {
      visibleWhen: { field: "authMethod", equals: "password" },
    });
    expect(isFieldVisible(field, { authMethod: "password" })).toBe(true);
  });

  it("returns false when condition is not met", () => {
    const field = passwordField("password", {
      visibleWhen: { field: "authMethod", equals: "password" },
    });
    expect(isFieldVisible(field, { authMethod: "key" })).toBe(false);
  });

  it("handles boolean condition values", () => {
    const field = textField("extraOption", {
      visibleWhen: { field: "advanced", equals: true },
    });
    expect(isFieldVisible(field, { advanced: true })).toBe(true);
    expect(isFieldVisible(field, { advanced: false })).toBe(false);
  });

  it("handles numeric condition values", () => {
    const field = textField("highPort", {
      visibleWhen: { field: "mode", equals: 2 },
    });
    expect(isFieldVisible(field, { mode: 2 })).toBe(true);
    expect(isFieldVisible(field, { mode: 1 })).toBe(false);
  });

  it("returns false when referenced field is missing", () => {
    const field = textField("extra", {
      visibleWhen: { field: "mode", equals: "advanced" },
    });
    expect(isFieldVisible(field, {})).toBe(false);
  });
});

describe("findPasswordPromptInfo", () => {
  it("returns prompt info when password field is visible and empty", () => {
    const settings = { authMethod: "password", host: "example.com", username: "admin" };
    const result = findPasswordPromptInfo(SSH_LIKE_SCHEMA, settings);
    expect(result).toEqual({
      hostKey: "host",
      usernameKey: "username",
      passwordKey: "password",
    });
  });

  it("returns null when password field is not visible", () => {
    const settings = { authMethod: "key" };
    const result = findPasswordPromptInfo(SSH_LIKE_SCHEMA, settings);
    expect(result).toBeNull();
  });

  it("returns null when password is already set", () => {
    const settings = { authMethod: "password", password: "secret" };
    const result = findPasswordPromptInfo(SSH_LIKE_SCHEMA, settings);
    expect(result).toBeNull();
  });

  it("returns null when schema has no password fields", () => {
    const schema: SettingsSchema = {
      groups: [
        {
          key: "conn",
          label: "Connection",
          fields: [textField("host")],
        },
      ],
    };
    expect(findPasswordPromptInfo(schema, {})).toBeNull();
  });

  it("returns prompt info for unconditional password field", () => {
    const schema: SettingsSchema = {
      groups: [
        {
          key: "conn",
          label: "Connection",
          fields: [textField("host"), textField("username"), passwordField("password")],
        },
      ],
    };
    const result = findPasswordPromptInfo(schema, { host: "h", username: "u" });
    expect(result).toEqual({
      hostKey: "host",
      usernameKey: "username",
      passwordKey: "password",
    });
  });
});

describe("findKeyPassphrasePromptInfo", () => {
  it("returns prompt info for key auth when the key is encrypted (#885)", () => {
    const settings = {
      authMethod: "key",
      host: "example.com",
      username: "admin",
    };
    const result = findKeyPassphrasePromptInfo(SSH_LIKE_SCHEMA, settings, true);
    expect(result).toEqual({
      hostKey: "host",
      usernameKey: "username",
      passwordKey: "password",
    });
  });

  it("prompts for an encrypted key even when savePassword is off (#885)", () => {
    const settings = { authMethod: "key", savePassword: false, host: "h", username: "u" };
    expect(findKeyPassphrasePromptInfo(SSH_LIKE_SCHEMA, settings, true)).not.toBeNull();
  });

  it("returns null for an unencrypted key even when savePassword is on (#885)", () => {
    const settings = { authMethod: "key", savePassword: true, host: "h", username: "u" };
    expect(findKeyPassphrasePromptInfo(SSH_LIKE_SCHEMA, settings, false)).toBeNull();
  });

  it("returns null for password auth (handled by findPasswordPromptInfo)", () => {
    const settings = { authMethod: "password" };
    expect(findKeyPassphrasePromptInfo(SSH_LIKE_SCHEMA, settings, true)).toBeNull();
  });

  it("returns null for agent auth", () => {
    const settings = { authMethod: "agent" };
    expect(findKeyPassphrasePromptInfo(SSH_LIKE_SCHEMA, settings, true)).toBeNull();
  });

  it("falls back to default field keys when the schema omits them", () => {
    const schema: SettingsSchema = {
      groups: [{ key: "conn", label: "Connection", fields: [textField("foo")] }],
    };
    const result = findKeyPassphrasePromptInfo(schema, { authMethod: "key" }, true);
    expect(result).toEqual({
      hostKey: "host",
      usernameKey: "username",
      passwordKey: "password",
    });
  });
});

const CREDENTIAL_SCHEMA: SettingsSchema = {
  groups: [
    {
      key: "auth",
      label: "Authentication",
      fields: [
        {
          key: "authMethod",
          label: "Auth Method",
          fieldType: {
            type: "select",
            options: [{ value: "password", label: "Password" }],
          },
          required: true,
        },
        passwordField("password", { visibleWhen: { field: "authMethod", equals: "password" } }),
        {
          key: "savePassword",
          label: "Save password",
          fieldType: { type: "boolean" },
          required: false,
          default: false,
        },
        textField("keyPath"),
      ],
    },
  ],
};

describe("filterCredentialFields", () => {
  it("keeps the password beside savePassword when mode is 'none' (#5186, #5835)", () => {
    const result = filterCredentialFields(CREDENTIAL_SCHEMA, "none");
    const keys = result.groups[0].fields.map((f) => f.key);
    // A "Save password" row never shows without its password field (#5835).
    expect(keys).toContain("password");
    // Kept so the form can show it disabled with an "Enable credential storage…" action.
    expect(keys).toContain("savePassword");
    expect(keys).toContain("authMethod");
    expect(keys).toContain("keyPath");
  });

  it("gives savePassword the help text for the active storage mode (#5186)", () => {
    const help = (mode: "none" | "os_keychain" | "master_password") =>
      filterCredentialFields(CREDENTIAL_SCHEMA, mode).groups[0].fields.find(
        (f) => f.key === "savePassword"
      )?.helpText;
    expect(help("none")).toContain("Credential storage is off");
    expect(help("os_keychain")).toContain("Secret Service keyring");
    expect(help("os_keychain")).not.toMatch(/master password/i);
    expect(help("master_password")).toContain("master password");
  });

  it("keeps all fields when mode is 'master_password'", () => {
    const result = filterCredentialFields(CREDENTIAL_SCHEMA, "master_password");
    const keys = result.groups[0].fields.map((f) => f.key);
    expect(keys).toContain("password");
    expect(keys).toContain("savePassword");
  });

  it("returns the schema unchanged when mode is undefined", () => {
    expect(filterCredentialFields(CREDENTIAL_SCHEMA, undefined)).toBe(CREDENTIAL_SCHEMA);
    const result = filterCredentialFields(CREDENTIAL_SCHEMA, undefined);
    const keys = result.groups[0].fields.map((f) => f.key);
    expect(keys).toContain("password");
    expect(keys).toContain("savePassword");
  });

  it("does not mutate the original schema", () => {
    const original = JSON.parse(JSON.stringify(CREDENTIAL_SCHEMA));
    filterCredentialFields(CREDENTIAL_SCHEMA, "none");
    expect(CREDENTIAL_SCHEMA).toEqual(original);
  });

  it("handles schema with no credential fields gracefully", () => {
    const schema: SettingsSchema = {
      groups: [{ key: "conn", label: "Connection", fields: [textField("host")] }],
    };
    const result = filterCredentialFields(schema, "none");
    expect(result.groups[0].fields.map((f) => f.key)).toEqual(["host"]);
  });
});

const RUNTIME_SCHEMA: SettingsSchema = {
  groups: [
    {
      key: "container",
      label: "Container",
      fields: [
        textField("image", { default: "ubuntu:22.04" }),
        {
          key: "runtime",
          label: "Runtime",
          fieldType: {
            type: "select",
            options: [
              { value: "auto", label: "Auto" },
              { value: "docker", label: "Docker" },
              { value: "podman", label: "Podman" },
            ],
          },
          required: true,
          default: "auto",
        },
      ],
    },
  ],
};

describe("filterRuntimeOptions", () => {
  it("keeps all options when both runtimes are available", () => {
    const result = filterRuntimeOptions(RUNTIME_SCHEMA, true, true);
    const runtimeField = result.groups[0].fields.find((f) => f.key === "runtime");
    expect(runtimeField?.fieldType).toEqual({
      type: "select",
      options: [
        { value: "auto", label: "Auto" },
        { value: "docker", label: "Docker" },
        { value: "podman", label: "Podman" },
      ],
    });
  });

  it("shows only Docker when only Docker is available", () => {
    const result = filterRuntimeOptions(RUNTIME_SCHEMA, true, false);
    const runtimeField = result.groups[0].fields.find((f) => f.key === "runtime");
    expect(runtimeField?.fieldType).toEqual({
      type: "select",
      options: [{ value: "docker", label: "Docker" }],
    });
  });

  it("shows only Podman when only Podman is available", () => {
    const result = filterRuntimeOptions(RUNTIME_SCHEMA, false, true);
    const runtimeField = result.groups[0].fields.find((f) => f.key === "runtime");
    expect(runtimeField?.fieldType).toEqual({
      type: "select",
      options: [{ value: "podman", label: "Podman" }],
    });
  });

  it("keeps all options when neither runtime is available (fallback)", () => {
    const result = filterRuntimeOptions(RUNTIME_SCHEMA, false, false);
    const runtimeField = result.groups[0].fields.find((f) => f.key === "runtime");
    expect(runtimeField?.fieldType).toEqual({
      type: "select",
      options: [
        { value: "auto", label: "Auto" },
        { value: "docker", label: "Docker" },
        { value: "podman", label: "Podman" },
      ],
    });
  });

  it("does not mutate the original schema", () => {
    const original = JSON.parse(JSON.stringify(RUNTIME_SCHEMA));
    filterRuntimeOptions(RUNTIME_SCHEMA, true, false);
    expect(RUNTIME_SCHEMA).toEqual(original);
  });

  it("leaves non-runtime fields unchanged", () => {
    const result = filterRuntimeOptions(RUNTIME_SCHEMA, true, false);
    const imageField = result.groups[0].fields.find((f) => f.key === "image");
    expect(imageField).toEqual(RUNTIME_SCHEMA.groups[0].fields[0]);
  });
});

describe("withSchemaDefaults", () => {
  const schema: SettingsSchema = {
    groups: [
      {
        key: "g",
        label: "G",
        fields: [
          {
            key: "autoReconnect",
            label: "Auto-Reconnect",
            fieldType: { type: "boolean" },
            required: false,
            default: true,
          },
          textField("host"),
        ],
      },
    ],
  };

  it("fills an omitted key with its schema default", () => {
    expect(withSchemaDefaults(schema, { host: "h" })).toEqual({ autoReconnect: true, host: "h" });
  });

  it("keeps an explicit value over the default, but not an undefined one", () => {
    expect(withSchemaDefaults(schema, { autoReconnect: false })).toEqual({ autoReconnect: false });
    expect(withSchemaDefaults(schema, { autoReconnect: undefined })).toEqual({
      autoReconnect: true,
    });
  });

  it("tolerates undefined settings", () => {
    expect(withSchemaDefaults(schema, undefined)).toEqual({ autoReconnect: true });
  });
});

describe("interpolateSettings", () => {
  it("substitutes {{key}} placeholders with the current values", () => {
    expect(
      interpolateSettings("Files go to {{sshHost}}, not {{ host }}.", {
        sshHost: "bastion.corp",
        host: "10.0.4.17",
      })
    ).toBe("Files go to bastion.corp, not 10.0.4.17.");
  });

  it("renders numbers and booleans as text", () => {
    expect(interpolateSettings("{{port}}/{{on}}", { port: 5900, on: true })).toBe("5900/true");
  });

  it("renders unset and structured values as empty", () => {
    expect(interpolateSettings("[{{missing}}][{{list}}]", { list: [1] })).toBe("[][]");
  });

  it("leaves text without placeholders unchanged", () => {
    expect(interpolateSettings("plain {text}", {})).toBe("plain {text}");
  });

  it("substitutes dotted keys, the form-derived saved-connection values (#4194)", () => {
    expect(
      interpolateSettings("to {{fileTransferVia.host}}", { "fileTransferVia.host": "tiger-box" })
    ).toBe("to tiger-box");
  });
});
