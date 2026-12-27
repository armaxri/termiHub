import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { dirname, join, relative, sep } from "path";
import { fileURLToPath } from "url";
import {
  CONNECTION_STATE_SURFACES,
  RETIRED_CONNECTION_STATE_WORDS,
  busyConnectHeading,
  connectStageHeading,
  connectionStateHeading,
  connectionStateWord,
  connectionVerb,
  reconnectingHeadingWithCause,
  sessionEndedCause,
  graphicalConnectionState,
  verbForState,
  type ConnectionState,
} from "./connectionStateCopy";
import { t, type MessageId } from "@/i18n/catalog";

/**
 * One wording for connection states (#6159). The words come from one map, and
 * every surface that shows a connection's state (the sidebar, tabs, the status
 * bar, overlays and toasts) takes them from it instead of typing its own.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_DIR = join(SRC_DIR, "..", "..");

/** Where the words themselves live: the catalog and the map that reads it. */
const SOURCES = new Set(["i18n/catalog.ts", "utils/connectionStateCopy.ts"]);

/** Every production `.ts`/`.tsx` file under `app/src/`, tests and generated types excluded. */
function productionFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "generated" || name === "test" || name === "__mocks__") continue;
      productionFiles(path, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) {
      out.push(path);
    }
  }
  return out;
}

/** Comments removed, so a sentence that explains the old wording is not copy. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** Whether `source` shows `text` as a whole string or a whole JSX text. */
function showsText(source: string, text: string): boolean {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const literal = new RegExp(`(["'\`])${escaped}\\.?\\1`);
  const jsx = new RegExp(`>\\s*${escaped}\\.?\\s*<`);
  return literal.test(source) || jsx.test(source);
}

const STATES: ConnectionState[] = [
  "connecting",
  "connected",
  "reconnecting",
  "failed",
  "ended",
  "notConnected",
];

describe("connection-state words", () => {
  it("names each state once", () => {
    expect(STATES.map(connectionStateWord)).toEqual([
      "Connecting",
      "Connected",
      "Reconnecting",
      "Connection failed",
      "Session ended",
      "Not connected",
    ]);
  });

  it("gives what lasts an ellipsis and what rests none", () => {
    expect(connectionStateHeading("connecting")).toBe("Connecting…");
    expect(connectionStateHeading("reconnecting")).toBe("Reconnecting…");
    expect(connectionStateHeading("failed")).toBe("Connection failed");
    expect(connectionStateHeading("ended")).toBe("Session ended");
  });

  it("offers one verb per state", () => {
    expect(STATES.map((s) => [s, verbForState(s)])).toEqual([
      ["connecting", "abort"],
      ["connected", null],
      ["reconnecting", "stopReconnecting"],
      ["failed", "retry"],
      ["ended", "reconnect"],
      ["notConnected", "connect"],
    ]);
    expect(connectionVerb("retry")).toBe("Retry");
    expect(connectionVerb("reconnect")).toBe("Reconnect");
    expect(connectionVerb("stopReconnecting")).toBe("Stop reconnecting");
    expect(connectionVerb("abort")).toBe("Abort");
    expect(connectionVerb("connect")).toBe("Connect");
  });
});

describe("every surface uses the map", () => {
  it.each(CONNECTION_STATE_SURFACES)("%s takes its words from connectionStateCopy", (file) => {
    const path = join(SRC_DIR, file);
    expect(existsSync(path), `${file} is listed but does not exist`).toBe(true);
    expect(readFileSync(path, "utf8")).toMatch(/from "@\/utils\/connectionStateCopy"/);
  });

  it("lists the sidebar, tabs, the status bar, overlays and toasts", () => {
    const areas = CONNECTION_STATE_SURFACES.map((f) => f.split("/").slice(0, 2).join("/"));
    for (const area of [
      "components/Sidebar",
      "components/Terminal",
      "components/StatusBar",
      "components/RemoteDesktop",
    ]) {
      expect(areas).toContain(area);
    }
    // The connect flow's "Connecting…" toast, and the editor's failed Test,
    // whose result line takes its words from testResultCopy (#6645).
    expect(CONNECTION_STATE_SURFACES).toContain("utils/connectSavedConnection.ts");
    expect(CONNECTION_STATE_SURFACES).toContain("components/ConnectionEditor/testResultCopy.ts");
  });

  it("no other file types a state word, heading or verb of its own", () => {
    const words = [
      ...STATES.filter((s) => s !== "connecting" && s !== "connected" && s !== "reconnecting").map(
        connectionStateWord
      ),
      connectionStateHeading("connecting"),
      connectionStateHeading("reconnecting"),
      connectionVerb("stopReconnecting"),
      ...RETIRED_CONNECTION_STATE_WORDS,
    ];
    const offenders: string[] = [];
    for (const path of productionFiles(SRC_DIR)) {
      const file = relative(SRC_DIR, path).split(sep).join("/");
      if (SOURCES.has(file)) continue;
      const source = withoutComments(readFileSync(path, "utf8"));
      for (const word of words) {
        if (showsText(source, word)) offenders.push(`${file}: "${word}"`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the catalog says no retired word", () => {
    const catalog = readFileSync(join(SRC_DIR, "i18n/catalog.ts"), "utf8");
    const values = [...catalog.matchAll(/^\s*"([\w.]+)":\s*$|^\s*"([\w.]+)":\s*"/gm)]
      .map((m) => (m[1] ?? m[2]) as MessageId)
      .map((id) => t(id))
      .filter((v): v is string => typeof v === "string");
    const retired = values.filter((v) =>
      RETIRED_CONNECTION_STATE_WORDS.some((w) => v === w || v.startsWith(`${w}.`))
    );
    expect(retired).toEqual([]);
  });

  it("the copy guide states every word", () => {
    const guide = readFileSync(join(REPO_DIR, "docs/copy-style.md"), "utf8");
    for (const s of STATES) expect(guide).toContain(connectionStateWord(s));
    for (const v of ["retry", "reconnect", "stopReconnecting", "abort", "connect"] as const) {
      expect(guide).toContain(connectionVerb(v));
    }
    expect(guide).toMatch(/## Glossary/);
    expect(guide).toMatch(/## Connection states/);
  });
});

describe("sessionEndedCause (#7113)", () => {
  it("says who ended the session when no reason was given", () => {
    expect(sessionEndedCause("server")).toBe("The server ended the session.");
    expect(sessionEndedCause("user", null)).toBe("You disconnected this session.");
    expect(sessionEndedCause("lost", "  ")).toBe("The connection was lost.");
  });

  it("prefers the reason the server or backend gave", () => {
    expect(sessionEndedCause("server", "The user logged off.")).toBe("The user logged off.");
  });

  it("names the host when given (#8478)", () => {
    expect(sessionEndedCause("server", null, "desk.example")).toBe(
      "desk.example ended the session."
    );
    expect(sessionEndedCause("user", null, "desk.example")).toBe(
      "You disconnected from desk.example."
    );
    expect(sessionEndedCause("lost", "", "desk.example")).toBe(
      "The connection to desk.example was lost."
    );
    // A given reason still wins.
    expect(sessionEndedCause("server", "The user logged off.", "desk.example")).toBe(
      "The user logged off."
    );
  });
});

describe("busyConnectHeading (#8755)", () => {
  it("connects to a host", () => {
    expect(busyConnectHeading("db", false)).toBe("Connecting to db");
    expect(busyConnectHeading("db", true)).toBe("Reconnecting to db");
  });

  it("starts a shell", () => {
    expect(busyConnectHeading("Zsh", false, true)).toBe("Starting Zsh…");
    expect(busyConnectHeading("Ubuntu-22.04", true, true)).toBe("Restarting Ubuntu-22.04…");
  });
});

describe("connectStageHeading (#5836, #9389)", () => {
  it.each([
    // SSH
    ["resolve", "Connecting to db…"],
    ["connect", "Connecting to db…"],
    ["hostKey", "Signing in to db…"],
    ["authenticate", "Signing in to db…"],
    ["shell", "Starting shell on db…"],
    // Telnet and serial
    ["session", "Connecting to db…"],
    ["openPort", "Connecting to db…"],
    // An agent-hosted session
    ["agent", "Connecting to db…"],
    ["start", "Connecting to db…"],
    // A remote desktop through a jump host
    ["tunnel", "Connecting to db…"],
    [undefined, "Connecting to db…"],
  ] as const)("on %s reads %s", (stage, heading) => {
    expect(connectStageHeading("db", stage)).toBe(heading);
  });

  it("a session that starts a shell reads Starting on every stage", () => {
    expect(connectStageHeading("Zsh", undefined, true)).toBe("Starting Zsh…");
    expect(connectStageHeading("Zsh", "start", true)).toBe("Starting Zsh…");
    expect(connectStageHeading("Ubuntu", "shell", true)).toBe("Starting Ubuntu…");
  });
});

describe("reconnectingHeadingWithCause (#7125)", () => {
  it("is the plain heading without a cause", () => {
    expect(reconnectingHeadingWithCause()).toBe("Reconnecting…");
    expect(reconnectingHeadingWithCause("  ")).toBe("Reconnecting…");
  });

  it("names the cause first, without its closing period", () => {
    expect(reconnectingHeadingWithCause("Connection refused.")).toBe(
      "Connection refused — reconnecting…"
    );
  });
});

describe("graphicalConnectionState (#7112)", () => {
  it.each([
    ["connecting", "connecting"],
    ["authenticating", "connecting"],
    ["active", "connected"],
    ["resizing", "connected"],
    ["reconnecting", "reconnecting"],
    ["connectFailed", "failed"],
    ["authFailed", "failed"],
    ["disconnected", "ended"],
    ["serverClosed", "ended"],
    ["closed", "ended"],
  ] as const)("reads a remote desktop's %s as %s", (state, shared) => {
    expect(graphicalConnectionState(state)).toBe(shared);
  });
});
