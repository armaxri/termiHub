/**
 * Every open tab and where it is (#7930), across panels and tab groups, and a
 * saved connection's open session tab in any group.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import { seedTwoGroupLayout } from "@/test/openTabsLayout";
import { openSessionOfConnection, openTabPlaces } from "./openTabPlaces";

beforeEach(() => {
  useAppStore.setState({ ...useAppStore.getInitialState() });
});

describe("openTabPlaces", () => {
  it("lists the tabs of every group, hidden ones too, with where each is", () => {
    seedTwoGroupLayout();
    const places = openTabPlaces(useAppStore.getState());
    expect(places.map((p) => [p.tab.id, p.where, p.current])).toEqual([
      ["local", "Main · Left panel", true],
      ["prod", "Main · Left panel", false],
      ["logs", "Main · Right panel", false],
      ["db", "Lab", false],
    ]);
  });

  it("says nothing about where with one group and one panel", () => {
    useAppStore.getState().addTab("Only", "local");
    const [only] = openTabPlaces(useAppStore.getState());
    expect(only.where).toBe("");
    expect(only.title).toBe("Only");
  });
});

describe("openSessionOfConnection", () => {
  it("finds a connection's tab in a hidden tab group", () => {
    seedTwoGroupLayout();
    const place = openSessionOfConnection(useAppStore.getState(), "c-db");
    expect(place?.tab.id).toBe("db");
    expect(place?.groupId).toBe("g-lab");
  });

  it("is null for a connection with no open tab", () => {
    seedTwoGroupLayout();
    expect(openSessionOfConnection(useAppStore.getState(), "c-none")).toBeNull();
    expect(openSessionOfConnection(useAppStore.getState(), "")).toBeNull();
  });
});
