import { describe, it, expect } from "vitest";
import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { PaletteEntry } from "./paletteEntry";
import {
  emptyQuerySections,
  isGoneTarget,
  searchSections,
  withoutTabsOfListedConnections,
} from "./paletteRanking";

function command(
  key: string,
  label: string,
  available = true,
  aliases: string[] = []
): PaletteEntry {
  return { kind: "command", key, label, accelerator: null, available, aliases, run: () => {} };
}

function connection(id: string, name: string): PaletteEntry {
  return {
    kind: "connection",
    key: `connection:${id}`,
    label: name,
    host: "",
    connection: { id, name } as never,
  };
}

function workspace(id: string, name: string): PaletteEntry {
  return {
    kind: "workspace",
    key: `workspace:${id}`,
    label: name,
    searchText: `Launch workspace: ${name}`,
    workspaceId: id,
  };
}

function setting(id: string, label: string, aliases: string[] = []): PaletteEntry {
  return {
    kind: "setting",
    key: `setting:${id}`,
    label,
    category: "general",
    page: "General",
    anchor: `setting-${id}`,
    aliases,
  };
}

function tab(id: string, title: string, current = false): PaletteEntry {
  const place = { tab: { id }, title, where: "", current } as unknown as OpenTabPlace;
  return { kind: "tab", key: `tab:${id}`, label: title, aliases: [], place };
}

const keysOf = (entries: PaletteEntry[]) => entries.map((e) => e.key);

/** A service's action row, named after it, as `serviceEntries` makes it (#8737). */
function serviceAction(id: string, verb: string, available = true): PaletteEntry {
  return {
    kind: "command",
    key: `command:${verb}-service-${id}`,
    label: id,
    does: verb,
    subject: `service:${id}`,
    searchText: `${verb} service: ${id}`,
    accelerator: null,
    available,
    aliases: [],
    service: true,
    run: () => {},
  };
}

describe("emptyQuerySections: one row per service (#8737)", () => {
  it("lists each service once, by its first action that can run", () => {
    const entries = [
      serviceAction("shop", "start"),
      serviceAction("shop", "activity"),
      serviceAction("shop", "edit"),
      serviceAction("docs", "stop", false),
      serviceAction("docs", "edit"),
      command("command:x", "Stop all services"),
    ];
    const services = emptyQuerySections(entries, []).flatMap((s) => s.entries);
    expect(keysOf(services)).toEqual([
      "command:x",
      "command:start-service-shop",
      "command:edit-service-docs",
    ]);
  });

  it("still lets a search find every action, and by its verb", () => {
    const entries = [serviceAction("shop", "start"), serviceAction("shop", "edit")];
    expect(keysOf(searchSections(entries, "shop")[0].entries)).toEqual([
      "command:start-service-shop",
      "command:edit-service-shop",
    ]);
    expect(keysOf(searchSections(entries, "edit shop")[0].entries)).toEqual([
      "command:edit-service-shop",
    ]);
  });
});

describe("emptyQuerySections (#6478, #6676)", () => {
  it("lists recent picks first, once, then the labelled parts in order", () => {
    const entries = [command("command:a", "Alpha"), workspace("w", "Lab"), tab("t", "bash")];
    const sections = emptyQuerySections(entries, ["workspace:w"]);
    expect(sections.map((s) => s.id)).toEqual(["recent", "tabs", "commands"]);
    expect(keysOf(sections[0].entries)).toEqual(["workspace:w"]);
  });

  it("leaves out what cannot run here, Recent included (#8535)", () => {
    const entries = [command("command:off", "Off", false), command("command:on", "On")];
    const sections = emptyQuerySections(entries, ["command:off"]);
    expect(sections.map((s) => s.id)).toEqual(["commands"]);
    expect(keysOf(sections[0].entries)).toEqual(["command:on"]);
  });

  describe("Get started (#8535)", () => {
    const firstSteps = [
      command("command:quit-app", "Quit termiHub"),
      command("command:restore-backup", "Restore from backup…"),
      command("command:import-from-tool", "Import from another tool…"),
      command("command:new-terminal", "New terminal"),
      command("command:quick-connect", "Quick connect…"),
      command("command:new-connection", "New connection…"),
    ];

    it("leads with the first steps, in order and once, while nothing is saved", () => {
      const sections = emptyQuerySections(firstSteps, ["command:new-terminal"]);
      expect(sections.map((s) => [s.id, s.label])).toEqual([
        ["get-started", "Get started"],
        ["commands", "Commands"],
      ]);
      expect(keysOf(sections[0].entries)).toEqual([
        "command:new-connection",
        // Right after New connection… (#10100).
        "command:quick-connect",
        "command:new-terminal",
        "command:import-from-tool",
        "command:restore-backup",
      ]);
      expect(keysOf(sections[1].entries)).toEqual(["command:quit-app"]);
    });

    it("is gone once a connection is saved", () => {
      const sections = emptyQuerySections([...firstSteps, connection("c", "Prod")], []);
      expect(sections.map((s) => s.id)).toEqual(["connections", "commands"]);
    });
  });

  it("never lists settings without a search", () => {
    expect(emptyQuerySections([setting("s", "Font size")], [])).toEqual([]);
  });
});

describe("searchSections (#6675, #7930)", () => {
  it("ranks settings among the results, after an equally good command (#8536)", () => {
    const entries = [setting("s", "Font size"), command("command:f", "Font zoom in")];
    const sections = searchSections(entries, "font");
    expect(sections.map((s) => [s.id, s.label])).toEqual([["results", null]]);
    expect(keysOf(sections[0].entries)).toEqual(["command:f", "setting:s"]);
  });

  it("ranks a contiguous match of any kind above a scattered-letter command (#8536)", () => {
    const entries = [
      // t-h-e-m-e in order, but never together.
      command("command:svc", "Toggle the menu here"),
      setting("theme", "Theme", ["dark", "light"]),
      setting("contrast", "Contrast", ["high contrast theme"]),
    ];
    expect(keysOf(searchSections(entries, "theme")[0].entries)).toEqual([
      "setting:theme",
      "setting:contrast",
      "command:svc",
    ]);
    expect(keysOf(searchSections(entries, "dark")[0].entries)[0]).toBe("setting:theme");
  });

  it("ranks a word a command is found by above a scattered match in a label", () => {
    const entries = [
      command("command:svc", "Show keyboard shortcuts"),
      command("command:new", "New connection…", true, ["SSH", "Serial"]),
    ];
    expect(keysOf(searchSections(entries, "ssh")[0].entries)).toEqual([
      "command:new",
      "command:svc",
    ]);
  });

  it("finds a setting by every word of the query, below a contiguous match", () => {
    const entries = [setting("theme", "Theme", ["dark"]), command("command:d", "Dark theme demo")];
    expect(keysOf(searchSections(entries, "dark theme")[0].entries)).toEqual([
      "command:d",
      "setting:theme",
    ]);
  });

  it("ranks a runnable entry and then an open tab above equal matches", () => {
    const entries = [
      command("command:x", "deploy", false),
      tab("t", "deploy"),
      command("command:y", "deploy"),
    ];
    const [results] = searchSections(entries, "deploy");
    expect(keysOf(results.entries)).toEqual(["tab:t", "command:y", "command:x"]);
  });

  it("ranks the tab the user is on after other tabs of equal rank (#8733)", () => {
    const entries = [tab("cur", "prod-db", true), tab("other", "staging-db")];
    expect(keysOf(searchSections(entries, "db")[0].entries)).toEqual(["tab:other", "tab:cur"]);
  });

  it("finds an entry by an alias only when the alias contains the query (#8733)", () => {
    const restore = command("command:restore-backup", "Restore from backup…", true, [
      "Move to a new computer",
    ]);
    // n-e-w-e-r is in the alias only as scattered letters.
    expect(searchSections([restore], "newer")).toEqual([]);
    expect(keysOf(searchSections([restore], "new computer")[0].entries)).toEqual([
      "command:restore-backup",
    ]);
  });

  it("still finds a row's own text by scattered letters", () => {
    const entries = [command("command:x", "Restore from backup…", true, ["x"])];
    expect(keysOf(searchSections(entries, "rfb")[0].entries)).toEqual(["command:x"]);
  });

  it("finds a workspace by its verb phrase", () => {
    const [results] = searchSections([workspace("w", "Lab")], "launch workspace");
    expect(keysOf(results.entries)).toEqual(["workspace:w"]);
  });
});

/** A remote agent's own row, found by its host and kind words (#8516). */
function agent(id: string, name: string): PaletteEntry {
  return {
    kind: "agent",
    key: `agent:${id}`,
    label: name,
    aliases: [`${id}.lan`, "", "remote agent server"],
    agentId: id,
    state: "Connected",
    action: "new-connection",
  };
}

/** An automation that can run. */
function automation(id: string, name: string): PaletteEntry {
  return {
    kind: "automation",
    key: `automation:${id}`,
    label: name,
    aliases: [],
    automationId: id,
    automation: { id, name, steps: [] } as never,
    triggersOff: false,
    blocked: null,
    blockedShort: null,
    notice: null,
  };
}

describe("searchSections: the user's words beat the app's words (#9090)", () => {
  const agents = [agent("vpn", "Build server behind the VPN"), agent("edge", "Edge gateway")];

  it("ranks a name that starts with a two-letter query above a prefix of a kind word", () => {
    const entries = [...agents, automation("release", "Release")];
    expect(keysOf(searchSections(entries, "re")[0].entries)).toEqual([
      "automation:release",
      "agent:vpn",
      "agent:edge",
    ]);
  });

  it("ranks a name the user gave above the app's command names of the same rank", () => {
    const blocked = { ...automation("release", "Release"), blocked: "off", blockedShort: "off" };
    const entries = [
      command("command:reset", "Reset interface size"),
      command("command:recent", "Recent notifications"),
      blocked,
      setting("restore", "Restore tabs"),
    ];
    expect(keysOf(searchSections(entries, "re")[0].entries)).toEqual([
      "automation:release",
      "command:recent",
      "command:reset",
      "setting:restore",
    ]);
  });

  it("still lists the agents first for a whole kind word", () => {
    const entries = [...agents, automation("deploy", "Deploy the agent build")];
    // "agent" starts a word of the automation's name, so it leads (#9090);
    // the agents follow, found by the whole word of what they are (#9041).
    expect(keysOf(searchSections(entries, "agent")[0].entries)).toEqual([
      "automation:deploy",
      "agent:vpn",
      "agent:edge",
    ]);
    const others = [
      agent("edge", "Edge gateway"),
      command("command:x", "Show the log", true, ["remote server"]),
    ];
    // A command found by an alias of the same rank comes after them.
    expect(keysOf(searchSections(others, "server")[0].entries)).toEqual([
      "agent:edge",
      "command:x",
    ]);
    // A prefix of the kind word ("serv") gives no lift: the command's alias is listed first.
    expect(keysOf(searchSections(others, "serv")[0].entries)).toEqual(["command:x", "agent:edge"]);
  });

  it("leaves out scattered-letter hits of commands that cannot run", () => {
    const entries = [
      command("command:focus-right", "Focus panel right", false),
      command("command:grow", "Grow panel height", false),
      automation("nightly", "Nightly backup"),
    ];
    expect(keysOf(searchSections(entries, "night")[0].entries)).toEqual(["automation:nightly"]);
    // A contiguous query still finds them, with their reason.
    expect(keysOf(searchSections(entries, "panel right")[0].entries)).toEqual([
      "command:focus-right",
    ]);
  });

  it("keeps scattered hits of what can run, and of anything while nothing better matches", () => {
    const entries = [
      command("command:on", "Focus panel right"),
      command("command:off", "Grow panel height", false),
      automation("nightly", "Nightly backup"),
    ];
    expect(keysOf(searchSections(entries, "night")[0].entries)).toEqual([
      "automation:nightly",
      "command:on",
    ]);
    expect(keysOf(searchSections(entries, "pnlht")[0].entries).sort()).toEqual([
      "command:off",
      "command:on",
    ]);
  });
});

describe("isGoneTarget (#6676)", () => {
  it("is true only for a stable key that no longer exists", () => {
    const live = new Set(["connection:a"]);
    expect(isGoneTarget("connection:a", live)).toBe(false);
    expect(isGoneTarget("connection:b", live)).toBe(true);
    expect(isGoneTarget("command:quit", live)).toBe(false);
  });
});

describe("one row per open session (#9224)", () => {
  /** A connection whose open session is tab `tabEntry`'s, here or on an agent. */
  function openConnection(id: string, name: string, tabEntry: PaletteEntry): PaletteEntry {
    const place = (tabEntry as Extract<PaletteEntry, { kind: "tab" }>).place;
    return { ...(connection(id, name) as object), openTab: place } as PaletteEntry;
  }
  function openAgentConnection(id: string, name: string, tabEntry: PaletteEntry): PaletteEntry {
    const place = (tabEntry as Extract<PaletteEntry, { kind: "tab" }>).place;
    return {
      kind: "agent-connection",
      key: `agent-connection:lab:${id}`,
      label: name,
      agentName: "Lab",
      agentId: "lab",
      definitionId: id,
      details: { name, sessionType: "shell" } as never,
      aliases: [],
      openTab: place,
    };
  }

  it("a search lists an open connection once, as its connection's row, first", () => {
    const dbTab = { ...tab("db", "Build Box"), aliases: ["Build Box"] } as PaletteEntry;
    const entries = [
      command("command:x", "Build all"),
      dbTab,
      openConnection("c", "Build Box", dbTab),
    ];
    const keys = keysOf(searchSections(entries, "Build Box").flatMap((s) => s.entries));
    expect(keys).toEqual(["connection:c"]);
  });

  it("an agent connection's open tab is listed once too", () => {
    const shellTab = tab("t1", "Bench shell");
    const entries = [shellTab, openAgentConnection("d1", "Bench shell", shellTab)];
    const keys = keysOf(searchSections(entries, "Bench").flatMap((s) => s.entries));
    expect(keys).toEqual(["agent-connection:lab:d1"]);
  });

  it("keeps a tab found by a title its connection is not found by", () => {
    const renamed = tab("db", "prod-logs");
    const entries = [renamed, openConnection("c", "Database", renamed)];
    const keys = keysOf(searchSections(entries, "prod-logs").flatMap((s) => s.entries));
    expect(keys).toEqual(["tab:db"]);
  });

  it("the empty list keeps only tabs with no saved connection under Open tabs", () => {
    const dbTab = tab("db", "Database");
    const entries = [tab("local", "Local shell"), dbTab, openConnection("c", "Database", dbTab)];
    const sections = emptyQuerySections(entries, []);
    expect(sections.map((s) => [s.id, keysOf(s.entries)])).toEqual([
      ["tabs", ["tab:local"]],
      ["connections", ["connection:c"]],
    ]);
  });

  it("leaves a connection's second tab listed", () => {
    const first = tab("a", "Database");
    const second = tab("b", "Database (2)");
    const out = withoutTabsOfListedConnections([
      first,
      second,
      openConnection("c", "Database", first),
    ]);
    expect(keysOf(out)).toEqual(["tab:b", "connection:c"]);
  });
});
