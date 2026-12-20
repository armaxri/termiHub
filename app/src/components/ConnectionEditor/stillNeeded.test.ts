import { describe, expect, it } from "vitest";

import type { SettingsSchema } from "@/types/generated/SettingsSchema";

import { connectionStillNeeded, connectionStillNeededFields, hasValue } from "./stillNeeded";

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

  it("marks a field that holds a wrong value as invalid, an empty one not (#8324)", () => {
    expect(
      connectionStillNeededFields(
        false,
        { host: "Host is required", username: "Too long" },
        SCHEMA,
        { host: "  ", username: "x".repeat(300) }
      )
    ).toEqual([
      { key: "host", label: "host" },
      { key: "username", label: "username", invalid: true },
    ]);
  });

  it("is empty when nothing is marked", () => {
    expect(connectionStillNeededFields(false, {}, SCHEMA)).toEqual([]);
  });
});

describe("hasValue (#8324)", () => {
  it.each([
    [undefined, false],
    [null, false],
    ["", false],
    ["   ", false],
    [[], false],
    ["x", true],
    [0, true],
    [99999, true],
    [false, true],
    [["a"], true],
  ])("%j holds a value: %s", (value, expected) => {
    expect(hasValue(value)).toBe(expected);
  });
});

describe("connectionStillNeeded (#6321)", () => {
  it("joins the labels into the footer line", () => {
    expect(connectionStillNeeded(false, { host: "x", username: "x" }, SCHEMA)).toBe(
      "Still needed: host, username"
    );
  });

  it("names a wrong value under Fix, after the missing ones (#8324)", () => {
    expect(
      connectionStillNeeded(false, { host: "Required", username: "Bad" }, SCHEMA, {
        username: "root",
      })
    ).toBe("Still needed: host · Fix: username");
    expect(connectionStillNeeded(false, { username: "Bad" }, SCHEMA, { username: "r" })).toBe(
      "Fix: username"
    );
  });

  it("is null when nothing is marked", () => {
    expect(connectionStillNeeded(false, {}, SCHEMA)).toBeNull();
  });
});
