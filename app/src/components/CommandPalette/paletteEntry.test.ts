import { describe, it, expect } from "vitest";
import type { OpenTabPlace } from "@/store/openTabPlaces";
import { startIndexOf, wayOnOf, type PaletteEntry } from "./paletteEntry";

function command(key: string, available = true): PaletteEntry {
  return {
    kind: "command",
    key,
    label: key,
    accelerator: null,
    available,
    aliases: [],
    run: () => {},
  };
}

function tab(id: string, current: boolean): PaletteEntry {
  const place = { tab: { id }, title: id, where: "", current } as unknown as OpenTabPlace;
  return { kind: "tab", key: `tab:${id}`, label: id, aliases: [], place };
}

describe("startIndexOf (#8733)", () => {
  it("starts on the top hit when it does something", () => {
    expect(startIndexOf([command("a"), command("b", false)])).toBe(0);
  });

  it("skips a disabled top hit when a later hit can run", () => {
    expect(startIndexOf([command("a", false), command("b", false), command("c")])).toBe(2);
  });

  it("skips the current tab, where Enter does nothing", () => {
    expect(startIndexOf([tab("here", true), tab("there", false)])).toBe(1);
  });

  it("stays on the top hit when nothing listed does anything", () => {
    expect(startIndexOf([command("a", false), tab("here", true)])).toBe(0);
    expect(startIndexOf([])).toBe(0);
  });
});

describe("wayOnOf (#10258)", () => {
  const way = { label: "Open settings", run: () => {} };
  const command = (available: boolean): PaletteEntry => ({
    kind: "command",
    key: "command:x",
    label: "X",
    accelerator: null,
    available,
    wayOn: way,
    aliases: [],
    run: () => {},
  });

  it("is a blocked command's way on", () => {
    expect(wayOnOf(command(false))).toBe(way);
  });

  it("is nothing on a row that can run, or has none", () => {
    expect(wayOnOf(command(true))).toBeUndefined();
    expect(wayOnOf(undefined)).toBeUndefined();
    expect(wayOnOf({ ...command(false), wayOn: undefined } as PaletteEntry)).toBeUndefined();
  });
});
