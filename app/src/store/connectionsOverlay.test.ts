import { describe, expect, it } from "vitest";

import type { SavedConnection } from "@/types/connection";

import { insertConnectionAfter, type ConnectionsView } from "./connectionsOverlay";

const conn = (id: string): SavedConnection => ({
  id,
  name: id,
  folderId: null,
  config: { type: "local", config: {} },
});

const view = (...ids: string[]): ConnectionsView => ({ folders: [], connections: ids.map(conn) });
const ids = (v: ConnectionsView) => v.connections.map((c) => c.id);

describe("insertConnectionAfter (#6841)", () => {
  it("inserts the connection right after the anchor", () => {
    expect(ids(insertConnectionAfter(conn("copy"), "a")(view("a", "b")))).toEqual([
      "a",
      "copy",
      "b",
    ]);
  });

  it("appends without an anchor or with an unknown one", () => {
    expect(ids(insertConnectionAfter(conn("copy"), null)(view("a", "b")))).toEqual([
      "a",
      "b",
      "copy",
    ]);
    expect(ids(insertConnectionAfter(conn("copy"), "gone")(view("a")))).toEqual(["a", "copy"]);
  });

  it("is idempotent: a connection already there is replaced in place", () => {
    const base = view("a", "copy", "b");
    const once = insertConnectionAfter({ ...conn("copy"), name: "new" }, "a")(base);
    expect(ids(once)).toEqual(["a", "copy", "b"]);
    expect(once.connections[1].name).toBe("new");
    expect(base.connections[1].name).toBe("copy");
  });
});
