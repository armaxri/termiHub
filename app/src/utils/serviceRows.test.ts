import { describe, expect, it } from "vitest";
import type { ServiceHealth, ServiceKind, ServiceModel } from "./serviceModel";
import {
  serviceRowKey,
  serviceRowLevel,
  serviceRows,
  standaloneServiceName,
  standaloneServiceNames,
  type ServiceEntry,
  type ServiceRow,
} from "./serviceRows";

interface Over {
  kind?: ServiceKind;
  health?: ServiceHealth;
  parent?: string;
  /** Its agent, which is offline. */
  away?: string;
  texts?: string[];
  model?: Partial<ServiceModel>;
  /** The folder of its group it is in (#9278). */
  folder?: string;
}

function entry(id: string, over: Over = {}): ServiceEntry {
  const { kind = "tunnel", health = "quiet", parent, away, texts = [], model, folder } = over;
  return {
    model: {
      id,
      kind,
      name: `name ${id}`,
      what: "Reach db through Build Box",
      technical: "Local",
      health,
      where: away ? { label: `agent ${away}`, agentId: away, name: `Agent ${away}` } : {},
      nextSteps: away ? [{ id: "connectAgent", label: "Connect agent" }] : [],
      ...model,
    } as ServiceModel,
    parentId: parent,
    texts,
    ...(folder !== undefined ? { folderId: folder } : {}),
  };
}

const show = (rows: ServiceRow[]) =>
  rows.map((row) => {
    switch (row.type) {
      case "group":
        return `${row.kind} ${row.shown === undefined ? "" : `${row.shown} of `}${row.models.length}${row.open ? "" : " closed"}`;
      case "agent":
        return `agent ${row.name} ${row.models.length}${row.open ? "" : " closed"}`;
      case "folder":
        return `${".".repeat(row.depth)}[${row.folder.name}]${row.isExpanded ? "" : ` ${row.count}`}${row.matched ? " *" : ""}`;
      case "service":
        // A dot for each level below its group's line.
        return `${".".repeat(serviceRowLevel(row) - 2)}${row.underAgent ? "> " : ""}${row.entry.model.id}`;
    }
  });

function rows(entries: ServiceEntry[], over: Partial<Parameters<typeof serviceRows>[0]> = {}) {
  return show(serviceRows({ entries, query: "", only: null, closed: new Set(), ...over }));
}

describe("the groups", () => {
  it("come in one order, each with its numbers, and only when they have rows", () => {
    const web = entry("web", { kind: "fileServer", health: "running" });
    expect(rows([web, entry("a", { health: "running" }), entry("b")])).toEqual([
      "tunnel 2",
      "a",
      "b",
      "fileServer 1",
      "web",
    ]);
    expect(rows([web])).toEqual(["fileServer 1", "web"]);
    expect(rows([])).toEqual([]);
  });

  it("can be closed, and open for what was asked for", () => {
    const entries = [entry("a", { health: "error" }), entry("b")];
    const closed = new Set(["tunnel"]);
    expect(rows(entries, { closed })).toEqual(["tunnel 2 closed"]);
    // A search counts once, beside the field (#8570): the group keeps its number.
    expect(rows(entries, { closed, query: "name b" })).toEqual(["tunnel 2", "b"]);
    expect(rows(entries, { closed, only: "error" })).toEqual(["tunnel 1 of 2", "a"]);
  });
});

describe("the order", () => {
  const entries = [
    entry("ok", { health: "running" }),
    entry("wait", { health: "waiting" }),
    entry("doubt", { health: "notKnown" }),
    entry("again", { health: "reconnecting" }),
    entry("bad", { health: "error" }),
  ];

  it("has what needs the user first, each part in the user's order (#9278)", () => {
    const step = { nextSteps: [{ id: "unlock" as const, label: "Unlock" }] };
    const all = [...entries, entry("locked", { health: "waiting", model: step })];
    expect(rows(all)).toEqual(["tunnel 6", "doubt", "bad", "locked", "ok", "wait", "again"]);
  });

  it("puts one that runs but fails after the problems, before the rest (#8499)", () => {
    const all = [...entries, entry("fails", { health: "failing" })];
    expect(rows(all)).toEqual(["tunnel 6", "doubt", "bad", "fails", "ok", "wait", "again"]);
    expect(rows(all, { only: "failing" })).toEqual(["tunnel 1 of 6", "fails"]);
  });

  it("keeps the order it is given: the user's (#9278)", () => {
    const some = ["Build 10", "build 2"].map((name) => entry(name, { model: { name } }));
    expect(rows(some)).toEqual(["tunnel 2", "Build 10", "build 2"]);
  });

  it("does not change under the pointer, and takes new rows at the end", () => {
    const held = ["group tunnel", "wait", "bad", "doubt", "ok", "again"];
    const added = [entry("new", { health: "error" }), ...entries];
    expect(rows(added, { held })).toEqual([
      "tunnel 6",
      "wait",
      "bad",
      "doubt",
      "ok",
      "again",
      "new",
    ]);
  });

  it("keeps a chained pair together, first when either half needs a look", () => {
    const pair = [
      entry("ok"),
      entry("parent"),
      entry("hop", { parent: "parent", health: "error" }),
    ];
    expect(rows(pair)).toEqual(["tunnel 3", "parent", ".hop", "ok"]);
    expect(rows(pair, { only: "error" })).toEqual(["tunnel 2 of 3", "parent", ".hop"]);
  });
});

describe("an offline agent", () => {
  it("gets one line inside its group, after the group's own services (#9279)", () => {
    const entries = [
      entry("a", { away: "x", health: "notKnown" }),
      entry("mid", { health: "running" }),
      entry("b", { away: "x", health: "waiting" }),
      entry("lone", { away: "y", health: "notKnown" }),
    ];
    expect(rows(entries)).toEqual(["tunnel 4", "lone", "mid", "agent Agent x 2", ".> a", ".> b"]);
  });

  it("stands in each group it has services in", () => {
    const entries = [
      entry("a", { away: "x", health: "error" }),
      entry("other", { health: "error" }),
      entry("s", { away: "x", kind: "fileServer" }),
    ];
    expect(rows(entries)).toEqual([
      "tunnel 2",
      "other",
      "agent Agent x 1",
      ".> a",
      "fileServer 1",
      "agent Agent x 1",
      ".> s",
    ]);
    expect(rows(entries, { only: "error" })).toEqual([
      "tunnel 2 of 2",
      "other",
      "agent Agent x 1",
      ".> a",
    ]);
  });

  it("can be closed, in every group at once, and opens for what was asked for", () => {
    const entries = [
      entry("a", { away: "x", health: "error" }),
      entry("b", { away: "x" }),
      entry("s", { away: "x", kind: "fileServer" }),
      entry("here"),
    ];
    const closed = new Set(["agent x"]);
    expect(rows(entries, { closed })).toEqual([
      "tunnel 3",
      "here",
      "agent Agent x 2 closed",
      "fileServer 1",
      "agent Agent x 1 closed",
    ]);
    expect(rows(entries, { closed, query: "name b" })).toEqual([
      "tunnel 3",
      "agent Agent x 2",
      ".> b",
    ]);
    // A closed group hides its agent too.
    expect(rows(entries, { closed: new Set(["tunnel"]) })).toEqual([
      "tunnel 3 closed",
      "fileServer 1",
      "agent Agent x 1",
      ".> s",
    ]);
  });

  it("orders several agents by name", () => {
    const entries = [
      entry("z1", { away: "z" }),
      entry("z2", { away: "z" }),
      entry("m1", { away: "m" }),
      entry("m2", { away: "m" }),
    ];
    expect(rows(entries).filter((row) => row.startsWith("agent"))).toEqual([
      "agent Agent m 2",
      "agent Agent z 2",
    ]);
  });

  it("has its stopped services under that line too, so it is shown once (#6342)", () => {
    const stoppedThere = (id: string, kind: ServiceKind = "tunnel") =>
      entry(id, {
        kind,
        model: { where: { label: "agent x", agentId: "x", name: "Agent x" }, nextSteps: [] },
      });
    const entries = [
      entry("a", { away: "x", health: "waiting" }),
      stoppedThere("b"),
      entry("here"),
      stoppedThere("s", "fileServer"),
    ];
    expect(rows(entries)).toEqual([
      "tunnel 3",
      "here",
      "agent Agent x 2",
      ".> a",
      ".> b",
      "fileServer 1",
      "agent Agent x 1",
      ".> s",
    ]);
    // An agent that is not offline keeps its services in their kinds.
    expect(rows([stoppedThere("b"), stoppedThere("c")])).toEqual(["tunnel 2", "b", "c"]);
  });

  it("does not take the hop, which runs on this computer, but keeps it with its parent", () => {
    const entries = [
      entry("p", { away: "x" }),
      entry("hop", { parent: "p" }),
      entry("q", { away: "x" }),
    ];
    expect(rows(entries)).toEqual(["tunnel 3", "agent Agent x 3", ".> p", "..hop", ".> q"]);
  });
});

describe("the search", () => {
  const entries = [
    entry("a", { texts: ["shop-web", "15432"], model: { description: "The wiki" } }),
    entry("b", { model: { technical: "Dynamic", machine: "Edge box" } }),
    entry("c", { kind: "fileServer", model: { address: { copy: "http://x:8080" } as never } }),
  ];
  it.each([
    ["shop-web", ["a"]],
    ["15432", ["a"]],
    ["WIKI", ["a"]],
    ["dynamic", ["b"]],
    ["edge", ["b"]],
    ["8080", ["c"]],
    ["name c", ["c"]],
    ["  ", ["a", "b", "c"]],
    ["nothing like it", []],
  ])("%j finds %j", (query, found) => {
    const shown = rows(entries, { query }).filter((row) => !/^(tunnel|fileServer) /.test(row));
    expect(shown).toEqual(found);
  });

  it("looks at the state, too", () => {
    const some = [entry("a", { model: { stateLabel: "Error" } }), entry("b")];
    expect(rows(some, { query: "error" })).toEqual(["tunnel 2", "a"]);
  });

  it("does not change the numbers of a group", () => {
    const some = [entry("a", { health: "running" }), entry("b", { health: "running" })];
    expect(rows(some, { query: "name b" })).toEqual(["tunnel 2", "b"]);
  });

  it("goes with a number", () => {
    const some = [entry("a", { health: "error" }), entry("b", { health: "error" }), entry("c")];
    expect(rows(some, { only: "error", query: "name b" })).toEqual(["tunnel 1 of 3", "b"]);
  });
});

it("a number that is gone shows all rows again", () => {
  expect(rows([entry("a"), entry("b")], { only: "error" })).toEqual(["tunnel 2", "a", "b"]);
});

it("every row has its own key", () => {
  const entries = [
    entry("a", { away: "x" }),
    entry("b", { away: "x" }),
    entry("c", { away: "x", kind: "fileServer" }),
    entry("d", { away: "x", kind: "fileServer" }),
  ];
  const keys = serviceRows({ entries, query: "", only: null, closed: new Set() }).map(
    serviceRowKey
  );
  // Two group lines, the agent's line in each, and four services.
  expect(keys).toHaveLength(8);
  expect(new Set(keys).size).toBe(8);
});

/** #8789: out of its list, a hop is named after its parent, as the Quit dialog does. */
describe("standaloneServiceName", () => {
  it("names a hop that keeps its made-with name after its parent", () => {
    expect(standaloneServiceName({ name: "On this computer" }, { name: "Shop database" })).toBe(
      "Shop database (hop on this computer)"
    );
  });

  it("keeps a renamed hop's name, and any name without a parent", () => {
    expect(standaloneServiceName({ name: "My hop" }, { name: "Shop database" })).toBe("My hop");
    expect(standaloneServiceName({ name: "On this computer" }, undefined)).toBe("On this computer");
  });

  it("maps every entry by id, the hop after its parent", () => {
    const entry = (id: string, name: string, parentId?: string) =>
      ({ model: { id, name }, parentId, texts: [] }) as unknown as ServiceEntry;
    const names = standaloneServiceNames([
      entry("a", "Shop database"),
      entry("hop", "On this computer", "a"),
    ]);
    expect([...names]).toEqual([
      ["a", "Shop database"],
      ["hop", "Shop database (hop on this computer)"],
    ]);
  });
});

describe("folders (#9278)", () => {
  const folder = (id: string, parentId: string | null = null, isExpanded = true) => ({
    id,
    name: `F ${id}`,
    parentId,
    isExpanded,
  });

  it("come first in their group, each service in its folder, all in the user's order", () => {
    const entries = [
      entry("top"),
      entry("in-a", { folder: "a" }),
      entry("in-b", { folder: "b" }),
      entry("hop", { parent: "in-b", folder: "elsewhere" }),
      entry("s", { kind: "fileServer", folder: "a" }),
    ];
    const folders = { tunnel: [folder("a"), folder("b", "a")] };
    expect(rows(entries, { folders })).toEqual([
      "tunnel 4",
      "[F a]",
      ".[F b]",
      "..in-b",
      // A hop shows in its parent's folder.
      "...hop",
      ".in-a",
      "top",
      // The other group's folders are its own: none here, so "a" is the top.
      "fileServer 1",
      "s",
    ]);
  });

  it("a closed folder says how many services it holds, its subfolders' too", () => {
    const entries = [entry("x", { folder: "b" }), entry("y", { folder: "a" }), entry("top")];
    const folders = { tunnel: [folder("a", null, false), folder("b", "a")] };
    expect(rows(entries, { folders })).toEqual(["tunnel 3", "[F a] 2", "top"]);
  });

  it("a search opens the folders above a match, and a folder whose name matches", () => {
    const entries = [entry("x", { folder: "b" }), entry("y", { folder: "c" }), entry("top")];
    const folders = {
      tunnel: [folder("a", null, false), folder("b", "a", false), folder("c", null, false)],
    };
    expect(rows(entries, { folders, query: "name x" })).toEqual([
      "tunnel 3",
      "[F a]",
      ".[F b]",
      "..x",
    ]);
    expect(rows(entries, { folders, query: "F c" })).toEqual(["tunnel 3", "[F c] *", ".y"]);
  });

  it("a chip shows the folders above what it leaves, and counts only those", () => {
    const entries = [
      entry("bad", { folder: "a", health: "error" }),
      entry("ok", { folder: "a" }),
      entry("top"),
    ];
    const folders = { tunnel: [folder("a", null, false)] };
    expect(rows(entries, { folders, only: "error" })).toEqual(["tunnel 1 of 3", "[F a]", ".bad"]);
  });

  it("a folder whose delete waits for its Undo is gone, and what it held a level up", () => {
    const entries = [entry("x", { folder: "b" })];
    const folders = { tunnel: [folder("a"), folder("b", "a")] };
    expect(rows(entries, { folders, hiddenFolders: new Set(["b"]) })).toEqual([
      "tunnel 1",
      "[F a]",
      ".x",
    ]);
  });

  it("an offline agent's line stays after the group's own services and folders", () => {
    const entries = [
      entry("a1", { away: "x", folder: "a" }),
      entry("a2", { away: "x" }),
      entry("in", { folder: "a" }),
    ];
    const folders = { tunnel: [folder("a")] };
    expect(rows(entries, { folders })).toEqual([
      "tunnel 3",
      "[F a]",
      ".in",
      "agent Agent x 2",
      ".> a1",
      ".> a2",
    ]);
  });

  it("a group with only folders still shows, to put a service in, but not for a search", () => {
    const entries = [entry("s", { kind: "fileServer" })];
    const folders = { tunnel: [folder("a")] };
    expect(rows(entries, { folders })).toEqual(["tunnel 0", "[F a]", "fileServer 1", "s"]);
    expect(rows(entries, { folders, query: "name s" })).toEqual(["fileServer 1", "s"]);
  });

  it("a folder row has its own key, apart from the other group's", () => {
    const all = serviceRows({
      entries: [entry("s", { kind: "fileServer" })],
      query: "",
      only: null,
      closed: new Set(),
      folders: { tunnel: [folder("a")], fileServer: [folder("a")] },
    });
    const keys = all.filter((row) => row.type === "folder").map(serviceRowKey);
    expect(keys).toEqual(["folder tunnel a", "folder fileServer a"]);
  });
});
