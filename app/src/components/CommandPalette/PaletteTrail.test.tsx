/**
 * One end for every palette row (#8083): a row's target and its kind are
 * joined by the same " · " on every kind of row, through `PaletteTrail`. A row
 * kind that renders its target or kind past it fails here.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { withTooltip } from "@/test/tooltip";
import { createRoot, type Root } from "react-dom/client";
import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { TerminalTab } from "@/types/terminal";
import type { Automation } from "@/types/generated/Automation";
import type { SavedConnection } from "@/types/connection";
import type { PaletteEntry } from "./paletteEntry";
import { PaletteOptionTrail, type PaletteTrailContext } from "./PaletteOptionTrail";
import { PALETTE_TRAIL_SEPARATOR } from "./PaletteTrail";

const context: PaletteTrailContext = {
  mode: "root",
  runTarget: "zsh",
  anyTerminal: true,
  connectionTypes: [{ typeId: "ssh", displayName: "SSH" } as never],
  tabStatusOf: () => ({ status: "connected" }),
};

const tab = { id: "t1", title: "Prod" } as TerminalTab;
const place = (where: string): OpenTabPlace =>
  ({ tab, title: "Prod", groupId: "g", panelId: "p", where, current: false }) as OpenTabPlace;
const connection = { id: "c1", name: "Prod", config: { type: "ssh" } } as SavedConnection;
const automation = {
  id: "a1",
  name: "Deploy",
  steps: [{ kind: "send-text" }],
} as unknown as Automation;

/** One entry of every kind: a new kind fails to compile until it is listed. */
const SAMPLES: { [K in PaletteEntry["kind"]]: Extract<PaletteEntry, { kind: K }> } = {
  command: {
    kind: "command",
    key: "command:x",
    label: "New terminal",
    accelerator: "Ctrl+T",
    available: true,
    aliases: [],
    run: () => {},
  },
  connection: {
    kind: "connection",
    key: "connection:c1",
    label: "Prod",
    host: "prod",
    connection,
    openTab: place("Lab"),
  },
  tab: { kind: "tab", key: "tab:t1", label: "Prod", aliases: [], place: place("Lab") },
  "agent-favorite": {
    kind: "agent-favorite",
    key: "agent-favorite:x",
    label: "Prod",
    agentName: "pi",
    agentId: "a",
    definitionId: "d",
    details: {} as never,
    starred: false,
  },
  agent: {
    kind: "agent",
    key: "agent:a",
    label: "pi",
    aliases: [],
    agentId: "a",
    state: "Offline",
    action: "connect",
  },
  "agent-connection": {
    kind: "agent-connection",
    key: "agent-connection:a:d",
    label: "Prod",
    agentName: "pi",
    agentId: "a",
    definitionId: "d",
    details: { name: "Prod", sessionType: "ssh" } as never,
    aliases: [],
  },
  automation: {
    kind: "automation",
    key: "automation:a1",
    label: "Deploy",
    aliases: [],
    automationId: "a1",
    automation,
    triggersOff: false,
    blocked: null,
    blockedShort: null,
    notice: null,
  },
  broadcast: {
    kind: "broadcast",
    key: "broadcast",
    label: "Run on broadcast group",
    aliases: [],
    available: true,
    unavailableReason: "",
  },
  "broadcast-pick": {
    kind: "broadcast-pick",
    key: "broadcast-pick:a1",
    label: "Deploy",
    automationId: "a1",
  },
  workspace: {
    kind: "workspace",
    key: "workspace:w",
    label: "Dev",
    searchText: "",
    workspaceId: "w",
  },
  setting: {
    kind: "setting",
    key: "setting:font",
    label: "Font size",
    category: "terminal" as never,
    page: "Terminal",
    anchor: "setting-fontSize",
    aliases: [],
  },
};

const mounted: Root[] = [];

afterEach(() => {
  act(() => mounted.splice(0).forEach((root) => root.unmount()));
  document.body.innerHTML = "";
});

function trailOf(entry: PaletteEntry, anotherId?: string): HTMLElement {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  mounted.push(root);
  act(() =>
    root.render(
      withTooltip(<PaletteOptionTrail entry={entry} context={context} anotherId={anotherId} />)
    )
  );
  return container;
}

describe("PaletteTrail (#8083)", () => {
  it("joins an automation row's target and kind with the shared separator", () => {
    const trail = trailOf(SAMPLES.automation);
    expect(trail.textContent).toBe(`Run in zsh${PALETTE_TRAIL_SEPARATOR}Automation`);
    expect(trail.querySelector(".command-palette__joint")?.textContent).toBe(" · ");
  });

  it("joins a setting row's page and kind the same way", () => {
    const trail = trailOf(SAMPLES.setting);
    expect(trail.textContent).toBe(`Terminal${PALETTE_TRAIL_SEPARATOR}Setting`);
  });

  it("joins an open connection's hint and type, the shortcut after both", () => {
    const trail = trailOf(SAMPLES.connection, "opt-another");
    expect(trail.textContent).toBe(
      `Go to open tab · Lab${PALETTE_TRAIL_SEPARATOR}SSH${trail.querySelector(".command-palette__another")?.textContent}`
    );
  });

  it("says an agent's state and its row action, then its kind (#8516)", () => {
    expect(trailOf(SAMPLES.agent).textContent).toBe("Offline · Connect · Remote agent");
  });

  it("names the agent a saved agent connection opens on, then its type (#8516)", () => {
    expect(trailOf(SAMPLES["agent-connection"]).textContent).toBe("On pi · SSH");
  });

  it("puts an open tab's status mark with its kind, after the joint", () => {
    const trail = trailOf(SAMPLES.tab);
    const joint = trail.querySelector(".command-palette__joint");
    expect(joint?.nextElementSibling?.classList.contains("command-palette__tab-status")).toBe(true);
    expect(trail.querySelector(".command-palette__type")?.textContent).toBe("Tab");
  });

  it("leaves the joint out when a row has a kind or a target only", () => {
    for (const entry of [SAMPLES.workspace, SAMPLES.broadcast, SAMPLES["agent-favorite"]]) {
      expect(trailOf(entry).querySelector(".command-palette__joint")).toBeNull();
    }
    const bare = trailOf({ ...SAMPLES.tab, key: "tab:bare", place: place("") });
    expect(bare.querySelector(".command-palette__joint")).toBeNull();
  });

  it.each(Object.values(SAMPLES))("renders a $kind row's end through PaletteTrail", (entry) => {
    const trail = trailOf(entry, "opt-another");
    const roots = trail.querySelectorAll(":scope > .command-palette__trail");
    expect(roots).toHaveLength(1);
    expect(trail.childNodes).toHaveLength(1);
  });

  it("keeps every row part inside PaletteTrail.tsx (source guard)", () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const offenders = readdirSync(dir)
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => f !== "PaletteTrail.tsx" && f !== "PaletteTarget.tsx")
      .filter((f) => {
        const src = readFileSync(join(dir, f), "utf8");
        return (
          src.includes("<PaletteTarget") ||
          src.includes("command-palette__type") ||
          src.includes("command-palette__target") ||
          src.includes("command-palette__joint")
        );
      });
    expect(offenders).toEqual([]);
  });
});
