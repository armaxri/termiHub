/**
 * The connection editor's Shell picker uses the shared shell names and marks
 * the same default the Session Picker preselects (#6996); a typed path is a
 * custom shell (#9582).
 */
import { describe, it, expect } from "vitest";
import type { ConnectionTypeInfo } from "@/services/api";
import type { SettingsSchema } from "@/types/schema";
import {
  labelLocalShellSchema,
  localShellDefault,
  localShellFormValues,
  localShellSavedValues,
  localShellTypedValue,
} from "./localShellSchema";
import { buildTypeDefaults } from "./connectionTypeDefaults";

/** The backend's local shell schema shape: raw kinds, platform default marked. */
function localSchema(): SettingsSchema {
  return {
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
                { value: "pwsh", label: "pwsh (default)", description: "C:\\pwsh.exe" },
                { value: "cmd", label: "cmd" },
                { value: "gitbash", label: "gitbash" },
                { value: "custom", label: "Custom..." },
              ],
            },
            required: false,
            default: "pwsh",
          },
          {
            key: "startingDirectory",
            label: "Starting directory",
            fieldType: { type: "text" },
            required: false,
          },
        ],
      },
    ],
  } as SettingsSchema;
}

function shellOptions(schema: SettingsSchema): { value: string; label: string }[] {
  const field = schema.groups[0].fields[0];
  const ft = field.fieldType;
  if (ft.type !== "select" && ft.type !== "combobox") throw new Error("not a list");
  return ft.options.map(({ value, label }) => ({ value, label }));
}

function localType(): ConnectionTypeInfo {
  return {
    typeId: "local",
    displayName: "Local Shell",
    icon: "local",
    schema: localSchema(),
    capabilities: { monitoring: false, fileBrowser: true, resize: true, persistent: false },
  } as ConnectionTypeInfo;
}

describe("labelLocalShellSchema (#6996, #9582)", () => {
  it("makes Shell a picker of display names without Custom... or a (default) label", () => {
    const field = labelLocalShellSchema(localSchema()).groups[0].fields[0];
    expect(field.fieldType.type).toBe("combobox");
    expect(shellOptions(labelLocalShellSchema(localSchema()))).toEqual([
      { value: "pwsh", label: "PowerShell 7" },
      { value: "cmd", label: "Command Prompt" },
      { value: "gitbash", label: "Git Bash" },
    ]);
  });

  it("drops the separate Shell executable path field", () => {
    const schema = localSchema();
    schema.groups[0].fields.splice(1, 0, {
      key: "customShellPath",
      label: "Shell executable path",
      fieldType: { type: "filePath", kind: "file" },
      required: true,
      visibleWhen: { field: "shell", equals: "custom" },
    } as SettingsSchema["groups"][number]["fields"][number]);
    const keys = labelLocalShellSchema(schema).groups[0].fields.map((f) => f.key);
    expect(keys).toEqual(["shell", "startingDirectory"]);
  });

  it("keeps the muted binary path, the schema default and other fields", () => {
    const schema = labelLocalShellSchema(localSchema());
    const field = schema.groups[0].fields[0];
    if (field.fieldType.type !== "combobox") throw new Error("not a combobox");
    expect(field.fieldType.options[0].description).toBe("C:\\pwsh.exe");
    expect(field.default).toBe("pwsh");
    expect(schema.groups[0].fields[1]).toEqual(localSchema().groups[0].fields[1]);
  });
});

describe("localShellDefault (#6996)", () => {
  it("marks the platform default when nothing is configured", () => {
    expect(localShellDefault(localSchema(), undefined)).toBe("pwsh");
  });

  it("marks Settings ▸ Default shell when this host offers it", () => {
    expect(localShellDefault(localSchema(), "gitbash")).toBe("gitbash");
  });

  it("keeps the platform default when the configured shell is missing", () => {
    expect(localShellDefault(localSchema(), "fish")).toBe("pwsh");
  });
});

describe("Shell picker values (#9582)", () => {
  const detected = ["zsh", "bash"];

  it("shows a saved Custom... shell as its path", () => {
    expect(
      localShellFormValues({ shell: "custom", customShellPath: "/opt/bin/xonsh", envVars: [] })
    ).toEqual({ shell: "/opt/bin/xonsh", envVars: [] });
    expect(localShellFormValues({ shell: "custom" })).toEqual({ shell: "" });
    expect(localShellTypedValue({ shell: "custom", customShellPath: "/opt/bin/xonsh" })).toBe(
      "/opt/bin/xonsh"
    );
  });

  it("shows any other shell as it is", () => {
    expect(localShellFormValues({ shell: "zsh", customShellPath: "/old" })).toEqual({
      shell: "zsh",
    });
  });

  it("saves a typed path as Custom... with its customShellPath", () => {
    expect(localShellSavedValues({ shell: "/opt/bin/xonsh" }, {}, detected)).toEqual({
      shell: "custom",
      customShellPath: "/opt/bin/xonsh",
    });
  });

  it("saves a detected shell or a shell kind as it is, keeping an earlier path", () => {
    expect(localShellSavedValues({ shell: "zsh" }, { customShellPath: "/old" }, detected)).toEqual({
      shell: "zsh",
      customShellPath: "/old",
    });
    expect(localShellSavedValues({ shell: "fish" }, {}, detected)).toEqual({ shell: "fish" });
    expect(localShellSavedValues({ shell: "wsl:Ubuntu" }, {}, detected)).toEqual({
      shell: "wsl:Ubuntu",
    });
  });

  it("round-trips a saved Custom... connection unchanged", () => {
    const saved = {
      shell: "custom",
      customShellPath: "C:\\tools\\elvish.exe",
      initialCommand: "ls",
    };
    expect(localShellSavedValues(localShellFormValues(saved), saved, detected)).toEqual(saved);
  });

  it("keeps a cleared picker empty, so Shell is required", () => {
    expect(localShellSavedValues({ shell: undefined }, {}, detected)).toEqual({
      shell: undefined,
    });
  });
});

describe("buildTypeDefaults — default shell (#6996)", () => {
  it("preselects Settings ▸ Default shell for a new local connection", () => {
    expect(buildTypeDefaults(localType(), { defaultShell: "gitbash" }).shell).toBe("gitbash");
  });

  it("keeps the platform default when no shell is configured", () => {
    expect(buildTypeDefaults(localType(), {}).shell).toBe("pwsh");
  });

  it("ignores a configured shell this host does not offer", () => {
    expect(buildTypeDefaults(localType(), { defaultShell: "fish" }).shell).toBe("pwsh");
  });

  it("carries Other shell… over as Custom... with its path (#7896)", () => {
    const defaults = buildTypeDefaults(localType(), {
      defaultShell: "custom",
      defaultCustomShellPath: "C:\\tools\\elvish.exe",
    });
    expect(defaults.shell).toBe("custom");
    expect(defaults.customShellPath).toBe("C:\\tools\\elvish.exe");
  });

  it("keeps the platform default when Other shell… has no path (#7896)", () => {
    const defaults = buildTypeDefaults(localType(), { defaultShell: "custom" });
    expect(defaults.shell).toBe("pwsh");
    expect(defaults).not.toHaveProperty("customShellPath");
  });

  it("does not apply to other connection types", () => {
    const wsl = { ...localType(), typeId: "wsl" };
    expect(buildTypeDefaults(wsl, { defaultShell: "gitbash" }).shell).toBe("pwsh");
  });
});
