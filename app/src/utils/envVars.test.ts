import { describe, it, expect } from "vitest";

import type { SettingsSchema } from "@/types/schema";
import {
  dropBlankEnvRows,
  dropBlankEnvRowsFromSettings,
  envVarRowError,
  isValidEnvVarName,
  looksLikeSecretName,
} from "./envVars";

const schema: SettingsSchema = {
  groups: [
    {
      key: "g",
      label: "G",
      fields: [
        { key: "envVars", label: "Env", fieldType: { type: "keyValueList" }, required: false },
        { key: "shell", label: "Shell", fieldType: { type: "text" }, required: false },
      ],
    },
  ],
} as SettingsSchema;

describe("envVars rules (#6995)", () => {
  it("validates names like the backend", () => {
    expect(isValidEnvVarName("PATH")).toBe(true);
    expect(isValidEnvVarName("_x1")).toBe(true);
    expect(isValidEnvVarName("")).toBe(false);
    expect(isValidEnvVarName("1X")).toBe(false);
    expect(isValidEnvVarName("MY VAR")).toBe(false);
    expect(isValidEnvVarName("A=B")).toBe(false);
    expect(isValidEnvVarName("A".repeat(257))).toBe(false);
  });

  it("flags secret-looking names", () => {
    expect(looksLikeSecretName("API_KEY")).toBe(true);
    expect(looksLikeSecretName("STAGE")).toBe(false);
  });

  it("reports each invalid row and accepts blank rows", () => {
    const rows = [
      { key: "A", value: "1" },
      { key: "A", value: "2" },
      { key: "", value: "orphan" },
      { key: "1X", value: "" },
      { key: "", value: "" },
    ];
    expect(envVarRowError(rows, 0)).toBeNull();
    expect(envVarRowError(rows, 1)).toMatch(/Duplicate/);
    expect(envVarRowError(rows, 2)).toMatch(/Enter a name/);
    expect(envVarRowError(rows, 3)).toMatch(/letters/);
    expect(envVarRowError(rows, 4)).toBeNull();
  });

  it("drops only fully blank rows", () => {
    expect(
      dropBlankEnvRows([
        { key: "A", value: "1" },
        { key: "", value: "" },
        { key: "", value: "x" },
      ])
    ).toEqual([
      { key: "A", value: "1" },
      { key: "", value: "x" },
    ]);
  });

  it("drops blank rows from every keyValueList field on save", () => {
    const settings = {
      envVars: [
        { key: "A", value: "1" },
        { key: "", value: "" },
      ],
      shell: "zsh",
    };
    expect(dropBlankEnvRowsFromSettings(settings, schema)).toEqual({
      envVars: [{ key: "A", value: "1" }],
      shell: "zsh",
    });
  });

  it("returns a saved connection's settings unchanged when nothing is blank", () => {
    const settings = { envVars: [{ key: "STAGE", value: "dev" }], shell: "zsh" };
    expect(dropBlankEnvRowsFromSettings(settings, schema)).toBe(settings);
    expect(dropBlankEnvRowsFromSettings(settings, undefined)).toBe(settings);
    const noList = { shell: "zsh" };
    expect(dropBlankEnvRowsFromSettings(noList, schema)).toBe(noList);
  });
});
