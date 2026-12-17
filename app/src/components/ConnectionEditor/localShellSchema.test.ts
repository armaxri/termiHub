/**
 * The connection editor's Shell select uses the shared shell names and marks
 * the same default the Session Picker preselects (#6996).
 */
import { describe, it, expect } from "vitest";
import type { ConnectionTypeInfo } from "@/services/api";
import type { SettingsSchema } from "@/types/schema";
import { labelLocalShellSchema } from "./localShellSchema";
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
  if (field.fieldType.type !== "select") throw new Error("not a select");
  return field.fieldType.options.map(({ value, label }) => ({ value, label }));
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

describe("labelLocalShellSchema (#6996)", () => {
  it("shows display names and marks the platform default when nothing is configured", () => {
    expect(shellOptions(labelLocalShellSchema(localSchema(), undefined))).toEqual([
      { value: "pwsh", label: "PowerShell 7 (default)" },
      { value: "cmd", label: "Command Prompt" },
      { value: "gitbash", label: "Git Bash" },
      { value: "custom", label: "Custom..." },
    ]);
  });

  it("marks Settings ▸ Default shell when this host offers it", () => {
    const labels = shellOptions(labelLocalShellSchema(localSchema(), "gitbash"));
    expect(labels.find((o) => o.value === "gitbash")?.label).toBe("Git Bash (default)");
    expect(labels.find((o) => o.value === "pwsh")?.label).toBe("PowerShell 7");
  });

  it("keeps the platform default marked when the configured shell is missing", () => {
    const labels = shellOptions(labelLocalShellSchema(localSchema(), "fish"));
    expect(labels.find((o) => o.value === "pwsh")?.label).toBe("PowerShell 7 (default)");
  });

  it("keeps the muted binary path and leaves other fields alone", () => {
    const schema = labelLocalShellSchema(localSchema(), undefined);
    const field = schema.groups[0].fields[0];
    if (field.fieldType.type !== "select") throw new Error("not a select");
    expect(field.fieldType.options[0].description).toBe("C:\\pwsh.exe");
    expect(schema.groups[0].fields[1]).toEqual(localSchema().groups[0].fields[1]);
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
