/** The derived-name pattern shared by the connection, tunnel and file-server editors (#10150). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  derivedName,
  takenNameSet,
  uniqueName,
  useDerivedName,
  type DerivedName,
} from "./useDerivedName";

describe("uniqueName", () => {
  it("numbers a taken name, ignoring case and spaces", () => {
    expect(uniqueName("db", new Set())).toBe("db");
    expect(uniqueName("DB", new Set(["db"]))).toBe("DB 2");
    expect(uniqueName("db", new Set(["db", "db 2"]))).toBe("db 3");
  });
});

describe("takenNameSet", () => {
  it("keys names trimmed and lower-cased", () => {
    expect(takenNameSet([" Build Box ", "db"])).toEqual(new Set(["build box", "db"]));
  });
});

describe("derivedName", () => {
  const none = new Set<string>();

  it("saves the suggestion while Name is blank", () => {
    expect(derivedName("", "Browse through Build Box", none)).toEqual({
      suggestedName: "Browse through Build Box",
      nameIsDerived: true,
      name: "Browse through Build Box",
    });
    expect(derivedName("   ", "db", none).name).toBe("db");
  });

  it("never replaces a typed name", () => {
    expect(derivedName("Mine", "db", none)).toEqual({
      suggestedName: "db",
      nameIsDerived: false,
      name: "Mine",
    });
  });

  it("makes the suggestion unique", () => {
    expect(derivedName("", "db", new Set(["db"])).name).toBe("db 2");
  });

  it("has no name without a suggestion", () => {
    expect(derivedName("", undefined, none)).toEqual({
      suggestedName: "",
      nameIsDerived: true,
      name: "",
    });
    expect(derivedName("", "  ", none).suggestedName).toBe("");
  });
});

describe("useDerivedName", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("follows the suggestion as the fields change", () => {
    let got: DerivedName | undefined;
    const taken = new Set(["browse through edge"]);
    function Harness({ suggestion }: { suggestion: string }) {
      got = useDerivedName("", suggestion, taken);
      return null;
    }
    act(() => root.render(createElement(Harness, { suggestion: "Browse through Build Box" })));
    expect(got?.name).toBe("Browse through Build Box");
    act(() => root.render(createElement(Harness, { suggestion: "Browse through Edge" })));
    expect(got?.name).toBe("Browse through Edge 2");
  });
});
