import { describe, expect, it } from "vitest";

import type { SettingsSchema } from "@/types/generated/SettingsSchema";

import { connectionStillNeeded, connectionStillNeededFields } from "./stillNeeded";

const SCHEMA = {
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
} as unknown as SettingsSchema;

describe("connectionStillNeededFields (#7912)", () => {
  it("names the Name first, then each marked field by its label, with its key", () => {
    expect(
      connectionStillNeededFields(true, { host: "Required", username: "Required" }, SCHEMA)
    ).toEqual([
      { key: "name", label: "a name" },
      { key: "host", label: "host" },
      { key: "username", label: "username" },
    ]);
  });

  it("falls back to the key for a field the schema does not know", () => {
    expect(connectionStillNeededFields(false, { secret: "Required" }, SCHEMA)).toEqual([
      { key: "secret", label: "secret" },
    ]);
  });

  it("is empty when nothing is marked", () => {
    expect(connectionStillNeededFields(false, {}, SCHEMA)).toEqual([]);
  });
});

describe("connectionStillNeeded (#6321)", () => {
  it("joins the labels into the footer line", () => {
    expect(connectionStillNeeded(false, { host: "x", username: "x" }, SCHEMA)).toBe(
      "Still needed: host, username"
    );
  });

  it("is null when nothing is marked", () => {
    expect(connectionStillNeeded(false, {}, SCHEMA)).toBeNull();
  });
});
