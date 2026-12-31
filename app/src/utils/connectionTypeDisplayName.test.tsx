/**
 * The one name a connection's kind goes by in lists, pickers and dialogs
 * (#9945): the registry's display name, else the shared label, never the raw id.
 */
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { ConnectionTypeInfo } from "@/types/generated/ConnectionTypeInfo";
import { connectionTypeName, useConnectionTypeName } from "./connectionTypeDisplayName";

const TYPES = [
  { typeId: "ssh", displayName: "SSH" },
  { typeId: "acme-plugin:modbus", displayName: "Modbus TCP" },
] as unknown as ConnectionTypeInfo[];

describe("connectionTypeName", () => {
  it("names a built-in type by its registry display name", () => {
    expect(connectionTypeName(TYPES, "ssh")).toBe("SSH");
  });

  it("names a plugin type by its registry display name", () => {
    expect(connectionTypeName(TYPES, "acme-plugin:modbus")).toBe("Modbus TCP");
  });

  it("falls back to the shared label when the registry has not loaded", () => {
    expect(connectionTypeName([], "local")).toBe("Local shell");
    expect(connectionTypeName([], "ssh")).toBe("SSH");
  });

  it("names nothing when a connection has no type, rather than crashing", () => {
    // Real data can lack a type: an old or hand-edited file, a half-loaded row.
    expect(connectionTypeName(TYPES, undefined)).toBe("");
    expect(connectionTypeName(TYPES, null)).toBe("");
    expect(connectionTypeName([], "")).toBe("");
  });

  it("never returns the raw lower-case id", () => {
    expect(connectionTypeName([], "telnet")).not.toBe("telnet");
  });
});

describe("useConnectionTypeName", () => {
  const initial = useAppStore.getState().connectionTypes;
  afterEach(() => useAppStore.setState({ connectionTypes: initial }));

  it("reads the live registry from the store", () => {
    useAppStore.setState({ connectionTypes: TYPES });
    let name: ((typeId: string) => string) | undefined;
    function Probe() {
      name = useConnectionTypeName();
      return null;
    }
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => root.render(<Probe />));
    expect(name?.("acme-plugin:modbus")).toBe("Modbus TCP");
    expect(name?.("local")).toBe("Local shell");
    act(() => root.unmount());
  });
});
