import { describe, it, expect } from "vitest";
import { ENV_ROWS_INVALID, settingsSchemaToZod } from "./settingsSchemaToZod";
import type { FieldType, SettingsField, SettingsSchema } from "@/types/schema";

function makeSchema(fields: SettingsSchema["groups"][0]["fields"]): SettingsSchema {
  return { groups: [{ key: "g", label: "Group", fields }] };
}

describe("settingsSchemaToZod", () => {
  describe("port field", () => {
    it("accepts valid ports (1–65535)", () => {
      const zod = settingsSchemaToZod(
        makeSchema([{ key: "port", label: "Port", fieldType: { type: "port" }, required: true }])
      );
      expect(zod.safeParse({ port: 1 }).success).toBe(true);
      expect(zod.safeParse({ port: 22 }).success).toBe(true);
      expect(zod.safeParse({ port: 65535 }).success).toBe(true);
    });

    it("rejects port 0 and 65536", () => {
      const zod = settingsSchemaToZod(
        makeSchema([{ key: "port", label: "Port", fieldType: { type: "port" }, required: true }])
      );
      expect(zod.safeParse({ port: 0 }).success).toBe(false);
      expect(zod.safeParse({ port: 65536 }).success).toBe(false);
    });

    it("rejects non-integer port", () => {
      const zod = settingsSchemaToZod(
        makeSchema([{ key: "port", label: "Port", fieldType: { type: "port" }, required: true }])
      );
      expect(zod.safeParse({ port: 22.5 }).success).toBe(false);
    });

    it("optional port accepts undefined", () => {
      const zod = settingsSchemaToZod(
        makeSchema([{ key: "port", label: "Port", fieldType: { type: "port" }, required: false }])
      );
      expect(zod.safeParse({}).success).toBe(true);
      expect(zod.safeParse({ port: undefined }).success).toBe(true);
      expect(zod.safeParse({ port: 22 }).success).toBe(true);
      expect(zod.safeParse({ port: 0 }).success).toBe(false);
    });
  });

  describe("number field", () => {
    it("applies min and max bounds", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          {
            key: "timeout",
            label: "Timeout",
            fieldType: { type: "number", min: 0, max: 300 },
            required: true,
          },
        ])
      );
      expect(zod.safeParse({ timeout: 0 }).success).toBe(true);
      expect(zod.safeParse({ timeout: 300 }).success).toBe(true);
      expect(zod.safeParse({ timeout: -1 }).success).toBe(false);
      expect(zod.safeParse({ timeout: 301 }).success).toBe(false);
    });

    it("optional number accepts undefined", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          {
            key: "timeout",
            label: "Timeout",
            fieldType: { type: "number", min: 0 },
            required: false,
          },
        ])
      );
      expect(zod.safeParse({}).success).toBe(true);
      expect(zod.safeParse({ timeout: 30 }).success).toBe(true);
    });
  });

  describe("text field", () => {
    it("required text field rejects empty string", () => {
      const zod = settingsSchemaToZod(
        makeSchema([{ key: "host", label: "Host", fieldType: { type: "text" }, required: true }])
      );
      expect(zod.safeParse({ host: "" }).success).toBe(false);
      expect(zod.safeParse({ host: "example.com" }).success).toBe(true);
    });

    it("optional text field accepts undefined and empty string", () => {
      const zod = settingsSchemaToZod(
        makeSchema([{ key: "host", label: "Host", fieldType: { type: "text" }, required: false }])
      );
      expect(zod.safeParse({}).success).toBe(true);
      expect(zod.safeParse({ host: "" }).success).toBe(true);
    });
  });

  describe("password field", () => {
    it("required password rejects empty string", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          { key: "pass", label: "Password", fieldType: { type: "password" }, required: true },
        ])
      );
      expect(zod.safeParse({ pass: "" }).success).toBe(false);
      expect(zod.safeParse({ pass: "secret" }).success).toBe(true);
    });
  });

  describe("boolean field", () => {
    it("accepts true/false and undefined", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          { key: "flag", label: "Flag", fieldType: { type: "boolean" }, required: false },
        ])
      );
      expect(zod.safeParse({ flag: true }).success).toBe(true);
      expect(zod.safeParse({ flag: false }).success).toBe(true);
      expect(zod.safeParse({}).success).toBe(true);
    });
  });

  describe("select field", () => {
    it("accepts an offered value", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          {
            key: "auth",
            label: "Auth",
            fieldType: { type: "select", options: [{ value: "key", label: "Key" }] },
            required: true,
          },
        ])
      );
      expect(zod.safeParse({ auth: "key" }).success).toBe(true);
    });

    // #6991: a saved value that is no longer offered — an unregistered WSL
    // distribution, an uninstalled shell — never saves silently.
    it("flags a saved value that is no longer offered (#6991)", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          {
            key: "distribution",
            label: "Distribution",
            fieldType: {
              type: "select",
              options: [{ value: "Ubuntu-24.04", label: "Ubuntu-24.04" }],
            },
            required: true,
          },
          {
            key: "shell",
            label: "Shell",
            fieldType: { type: "select", options: [{ value: "zsh", label: "zsh" }] },
            required: false,
          },
        ])
      );
      const result = zod.safeParse({ distribution: "Ubuntu-22.04", shell: "fish" });
      expect(result.success).toBe(false);
      const messages = result.error!.issues.map((i) => `${i.path[0] as string}: ${i.message}`);
      expect(messages).toEqual([
        'distribution: "Ubuntu-22.04" is not available on this computer any more. Choose another.',
        'shell: "fish" is not available on this computer any more. Choose another.',
      ]);
      // An empty optional select is not stale.
      expect(zod.safeParse({ distribution: "Ubuntu-24.04", shell: null }).success).toBe(true);
    });

    it("rejects a missing or null value when required", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          {
            key: "auth",
            label: "Auth",
            fieldType: { type: "select", options: [{ value: "key", label: "Key" }] },
            required: true,
          },
        ])
      );
      expect(zod.safeParse({}).success).toBe(false);
      expect(zod.safeParse({ auth: null }).success).toBe(false);
    });

    // #3298: a stored config that simply omits an optional select (e.g. a remote
    // agent saved before `updateStrategy` existed) must not make the form
    // invalid; a type-switch clears it to `null` (#1820/#2467), also valid.
    it("accepts undefined and null when optional (#3298)", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          {
            key: "strategy",
            label: "Strategy",
            fieldType: {
              type: "select",
              options: [
                { value: "immediate", label: "Immediate" },
                { value: "coordinated", label: "Coordinated" },
              ],
            },
            required: false,
            default: "immediate",
          },
        ])
      );
      expect(zod.safeParse({}).success).toBe(true);
      expect(zod.safeParse({ strategy: undefined }).success).toBe(true);
      expect(zod.safeParse({ strategy: null }).success).toBe(true);
      expect(zod.safeParse({ strategy: "coordinated" }).success).toBe(true);
      expect(zod.safeParse({ strategy: 42 }).success).toBe(false);
    });
  });

  describe("keyValueList field", () => {
    it("accepts array of key-value pairs and undefined", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          { key: "env", label: "Env", fieldType: { type: "keyValueList" }, required: false },
        ])
      );
      expect(zod.safeParse({ env: [{ key: "A", value: "1" }] }).success).toBe(true);
      expect(zod.safeParse({ env: [] }).success).toBe(true);
      expect(zod.safeParse({}).success).toBe(true);
    });

    // #6995: the workspace editor's name rules block Save.
    it.each([
      ["a name with a space", [{ key: "MY VAR", value: "1" }]],
      ["a name with =", [{ key: "A=B", value: "1" }]],
      ["a leading digit", [{ key: "1X", value: "1" }]],
      ["a value without a name", [{ key: "", value: "1" }]],
      [
        "a duplicate name",
        [
          { key: "A", value: "1" },
          { key: "A", value: "2" },
        ],
      ],
    ])("rejects %s, on the row's key", (_, rows) => {
      const zod = settingsSchemaToZod(
        makeSchema([
          { key: "env", label: "Env", fieldType: { type: "keyValueList" }, required: false },
        ])
      );
      const result = zod.safeParse({ env: rows });
      expect(result.success).toBe(false);
      const issue = result.error?.issues[0];
      expect(issue?.path).toEqual(["env", rows.length - 1, "key"]);
      expect(issue?.message).toBe(ENV_ROWS_INVALID);
    });

    it("accepts a fully blank row (it is dropped on save)", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          { key: "env", label: "Env", fieldType: { type: "keyValueList" }, required: false },
        ])
      );
      expect(
        zod.safeParse({
          env: [
            { key: "A", value: "1" },
            { key: "", value: "" },
          ],
        }).success
      ).toBe(true);
    });
  });

  describe("objectList field", () => {
    it("accepts array of objects and undefined", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          {
            key: "volumes",
            label: "Volumes",
            fieldType: { type: "objectList", fields: [] },
            required: false,
          },
        ])
      );
      expect(zod.safeParse({ volumes: [{ host: "/a", container: "/b" }] }).success).toBe(true);
      expect(zod.safeParse({ volumes: [] }).success).toBe(true);
      expect(zod.safeParse({}).success).toBe(true);
    });
  });

  // Regression for #2467: when the connection type changes, ConnectionSettingsForm
  // clears every field to `null` (not `undefined`) so react-hook-form's per-name
  // value cache cannot leak the previous type's value (#1820). A bare
  // `.optional()` accepts only `undefined`, so those `null`-cleared optional
  // fields (e.g. SSH Advanced `shell` / `connectTimeoutSecs`) failed validation
  // as "Invalid input", leaving Save and connect permanently disabled for SSH.
  // Optional fields must therefore also accept `null`.
  it("a required dockerContainer field rejects an empty value (PROD-017)", () => {
    const zod = settingsSchemaToZod(
      makeSchema([
        {
          key: "existingContainer",
          label: "Existing Container",
          fieldType: { type: "dockerContainer" },
          required: true,
        },
      ])
    );
    expect(zod.safeParse({ existingContainer: "" }).success).toBe(false);
    expect(zod.safeParse({ existingContainer: "web" }).success).toBe(true);
  });

  describe("baudRate (#6931)", () => {
    const baud = (required: boolean) =>
      settingsSchemaToZod(
        makeSchema([
          {
            key: "baudRate",
            label: "Baud rate",
            fieldType: { type: "baudRate", options: [{ value: "115200", label: "115200" }] },
            required,
          },
        ])
      );

    it("accepts a listed rate, a custom rate and a stored number", () => {
      const zod = baud(true);
      for (const v of ["115200", "1843200", 74880]) {
        expect(zod.safeParse({ baudRate: v }).success).toBe(true);
      }
    });

    it("rejects zero, negative, fractional and non-numeric rates", () => {
      const zod = baud(true);
      for (const v of ["0", "-9600", "9600.5", "fast", 0]) {
        const result = zod.safeParse({ baudRate: v });
        expect(result.success).toBe(false);
        expect(result.error?.issues[0].message).toBe("Enter a positive whole number");
      }
    });

    it("says a cleared required rate is required", () => {
      const result = baud(true).safeParse({ baudRate: "" });
      expect(result.error?.issues[0].message).toBe("Baud rate is required");
    });

    it("an optional rate accepts null", () => {
      expect(baud(false).safeParse({ baudRate: null }).success).toBe(true);
    });
  });

  describe("optional fields accept null (type-switch clears to null, #2467)", () => {
    it("optional text/password/filePath/serialPort/dockerContainer accept null", () => {
      const types: FieldType["type"][] = [
        "text",
        "password",
        "filePath",
        "serialPort",
        "dockerContainer",
      ];
      for (const type of types) {
        const zod = settingsSchemaToZod(
          makeSchema([{ key: "f", label: "F", fieldType: { type } as FieldType, required: false }])
        );
        expect(zod.safeParse({ f: null }).success).toBe(true);
      }
    });

    it("optional number accepts null", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          { key: "n", label: "N", fieldType: { type: "number", min: 0 }, required: false },
        ])
      );
      expect(zod.safeParse({ n: null }).success).toBe(true);
    });

    it("optional port accepts null", () => {
      const zod = settingsSchemaToZod(
        makeSchema([{ key: "port", label: "Port", fieldType: { type: "port" }, required: false }])
      );
      expect(zod.safeParse({ port: null }).success).toBe(true);
    });

    it("boolean/keyValueList/objectList accept null", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          { key: "flag", label: "Flag", fieldType: { type: "boolean" }, required: false },
          { key: "env", label: "Env", fieldType: { type: "keyValueList" }, required: false },
          {
            key: "vols",
            label: "Vols",
            fieldType: { type: "objectList", fields: [] },
            required: false,
          },
        ])
      );
      expect(zod.safeParse({ flag: null, env: null, vols: null }).success).toBe(true);
    });

    it("a required field still rejects null", () => {
      const zod = settingsSchemaToZod(
        makeSchema([{ key: "host", label: "Host", fieldType: { type: "text" }, required: true }])
      );
      expect(zod.safeParse({ host: null }).success).toBe(false);
    });
  });

  describe("multiple fields", () => {
    it("validates all fields in the schema", () => {
      const zod = settingsSchemaToZod(
        makeSchema([
          { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
          { key: "port", label: "Port", fieldType: { type: "port" }, required: true },
        ])
      );
      expect(zod.safeParse({ host: "example.com", port: 22 }).success).toBe(true);
      expect(zod.safeParse({ host: "", port: 22 }).success).toBe(false);
      expect(zod.safeParse({ host: "example.com", port: 0 }).success).toBe(false);
    });

    it("collects fields from all groups", () => {
      const schema: SettingsSchema = {
        groups: [
          {
            key: "g1",
            label: "G1",
            fields: [{ key: "host", label: "Host", fieldType: { type: "text" }, required: true }],
          },
          {
            key: "g2",
            label: "G2",
            fields: [{ key: "port", label: "Port", fieldType: { type: "port" }, required: true }],
          },
        ],
      };
      const zod = settingsSchemaToZod(schema);
      expect(zod.safeParse({ host: "example.com", port: 22 }).success).toBe(true);
      expect(zod.safeParse({ host: "example.com", port: 0 }).success).toBe(false);
    });
  });

  describe("cleared required fields (UISF2-003)", () => {
    const messageFor = (field: SettingsField, value: unknown) => {
      const result = settingsSchemaToZod(makeSchema([field])).safeParse({ [field.key]: value });
      return result.success ? undefined : result.error.issues[0].message;
    };

    it("names the field instead of reporting a raw type error", () => {
      const host: SettingsField = {
        key: "host",
        label: "Host",
        fieldType: { type: "text" },
        required: true,
      };
      expect(messageFor(host, undefined)).toBe("Host is required");
      expect(messageFor(host, null)).toBe("Host is required");
      expect(messageFor(host, "")).toBe("Host is required");

      const port: SettingsField = {
        key: "port",
        label: "Port",
        fieldType: { type: "port" },
        required: true,
      };
      expect(messageFor(port, undefined)).toBe("Port is required");
      expect(messageFor(port, 0)).toBe("Port must be between 1 and 65535");

      const mode: SettingsField = {
        key: "mode",
        label: "Mode",
        fieldType: { type: "select", options: [] },
        required: true,
      };
      expect(messageFor(mode, null)).toBe("Mode is required");
    });

    it("still lets an optional field be null after a type switch (#2467)", () => {
      const shell: SettingsField = {
        key: "shell",
        label: "Shell",
        fieldType: { type: "text" },
        required: false,
      };
      expect(messageFor(shell, null)).toBeUndefined();
    });
  });
});
