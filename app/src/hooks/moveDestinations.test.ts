import { describe, it, expect, beforeEach } from "vitest";
import { installMemoryStorage } from "@/test/memoryStorage";
import {
  MAX_MOVE_DESTINATIONS,
  MOVE_DESTINATIONS_KEY,
  moveDestinations,
  rememberMoveDestination,
} from "./moveDestinations";

describe("recent Move to… destinations (#10184)", () => {
  beforeEach(() => installMemoryStorage());

  it("has none before the first move, and none without a scope", () => {
    expect(moveDestinations("connection:a")).toEqual([]);
    rememberMoveDestination(null, "/x");
    expect(moveDestinations(null)).toEqual([]);
  });

  it("keeps the latest first, once each, per scope", () => {
    rememberMoveDestination("connection:a", "/one");
    rememberMoveDestination("connection:a", "/two");
    rememberMoveDestination("connection:a", "/one");
    rememberMoveDestination("connection:b", "/other");
    expect(moveDestinations("connection:a")).toEqual(["/one", "/two"]);
    expect(moveDestinations("connection:b")).toEqual(["/other"]);
  });

  it("keeps only the last few", () => {
    for (let i = 0; i < MAX_MOVE_DESTINATIONS + 3; i++) rememberMoveDestination("s", `/d${i}`);
    const kept = moveDestinations("s");
    expect(kept).toHaveLength(MAX_MOVE_DESTINATIONS);
    expect(kept[0]).toBe(`/d${MAX_MOVE_DESTINATIONS + 2}`);
  });

  it("reads a broken store as empty", () => {
    window.localStorage.setItem(MOVE_DESTINATIONS_KEY, "{not json");
    expect(moveDestinations("s")).toEqual([]);
    window.localStorage.setItem(MOVE_DESTINATIONS_KEY, JSON.stringify({ s: [1, "/ok"] }));
    expect(moveDestinations("s")).toEqual(["/ok"]);
  });
});
