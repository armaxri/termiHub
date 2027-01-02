/**
 * One "off, and why" look for every palette row (#9091): a row of any kind
 * that cannot run says why in its reason slot, through the shared blocked
 * mark; an available command's description is never drawn there.
 */
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Automation } from "@/types/generated/Automation";
import { TooltipProvider } from "@/components/ui/Tooltip";
import { flushAsync } from "@/test/flushAsync";
import type { PaletteEntry } from "./paletteEntry";
import { PaletteOption } from "./PaletteOption";
import { commandEntries } from "./paletteCommandEntries";
import type { PaletteTrailContext } from "./PaletteOptionTrail";

const context: PaletteTrailContext = {
  mode: "root",
  runTarget: "zsh",
  anyTerminal: true,
  connectionTypes: [],
  tabStatusOf: () => undefined,
};

const automation = { id: "a1", name: "Deploy", steps: [] } as unknown as Automation;

/** A row of every kind that can be off, each off for its own reason. */
const OFF: PaletteEntry[] = [
  {
    kind: "command",
    key: "command:close-tab",
    label: "Close tab",
    accelerator: "Ctrl+W",
    available: false,
    unavailableReason: "No tab open",
    aliases: [],
    run: () => {},
  },
  {
    kind: "automation",
    key: "automation:a1",
    label: "Deploy",
    aliases: [],
    automationId: "a1",
    automation,
    triggersOff: true,
    blocked: "This automation needs a newer termiHub.",
    blockedShort: "needs a newer termiHub",
    notice: null,
  },
  {
    kind: "agent",
    key: "agent:pi",
    label: "Raspberry Pi",
    aliases: [],
    agentId: "pi",
    state: "Setting up",
    action: null,
  },
  {
    kind: "broadcast",
    key: "broadcast",
    label: "Run on broadcast group",
    aliases: [],
    available: false,
    unavailableReason: "No connected terminal in the group",
  },
];

const mounted: Root[] = [];

afterEach(() => {
  act(() => mounted.splice(0).forEach((root) => root.unmount()));
  document.body.innerHTML = "";
});

function rowOf(entry: PaletteEntry): HTMLElement {
  const container = document.body.appendChild(document.createElement("ul"));
  const root = createRoot(container);
  mounted.push(root);
  act(() =>
    root.render(
      <TooltipProvider delayDuration={0}>
        <PaletteOption
          entry={entry}
          optionProps={{
            id: `opt-${entry.key}`,
            role: "option",
            "aria-selected": false,
            onMouseMove: () => {},
            onClick: () => {},
          }}
          active={false}
          context={context}
          activate={() => {}}
        />
      </TooltipProvider>
    )
  );
  return container.querySelector<HTMLElement>('[role="option"]')!;
}

/** The reason slot's shape: its classes, its glyph's and its words' place. */
function shapeOf(reason: Element): string {
  return Array.from(reason.children)
    .map(
      (child) => `${child.tagName}.${child.className}:${child.querySelector("svg") ? "svg" : ""}`
    )
    .join(" ");
}

describe("PaletteOption: one look for a row that cannot run (#9091)", () => {
  it.each(OFF.map((entry) => [entry.kind, entry] as const))(
    "a %s says why in the reason slot, through the blocked mark",
    (_kind, entry) => {
      const row = rowOf(entry);
      expect(row.getAttribute("aria-disabled")).toBe("true");
      const reason = row.querySelector(".command-palette__reason")!;
      expect(reason.textContent).toMatch(/^Blocked · \S/);
      // The amber "no" sign every blocked mark draws.
      expect(reason.querySelector(".command-palette__reason-mark svg")).not.toBeNull();
      expect(row.getAttribute("aria-describedby")).toBe(reason.id);
      // Never said a second time at the row's end.
      expect(row.querySelector(".command-palette__trail")?.textContent).not.toMatch(/Blocked/);
    }
  );

  it("draws the same reason element for every kind", () => {
    const shapes = OFF.map((entry) =>
      shapeOf(rowOf(entry).querySelector(".command-palette__reason")!)
    );
    expect(new Set(shapes).size).toBe(1);
  });

  it("says an automation's few words on its row and keeps its triggers at the end", () => {
    const row = rowOf(OFF[1]);
    expect(row.querySelector(".command-palette__reason")?.textContent).toBe(
      "Blocked · needs a newer termiHub"
    );
    expect(row.querySelector(".command-palette__target")?.textContent).toBe("Triggers off");
  });

  it("says a disabled agent's state once, in the reason slot", () => {
    const row = rowOf(OFF[2]);
    expect(row.querySelector(".command-palette__reason")?.textContent).toBe("Blocked · Setting up");
    expect(row.querySelector(".command-palette__target")).toBeNull();
  });
});

describe("PaletteOption: an available command's description (#9091)", () => {
  const disconnect: PaletteEntry = {
    kind: "command",
    key: "command:disconnect-agent-lab",
    label: "Raspberry Pi in the lab behind the office firewall",
    does: "Disconnect",
    subject: "agent:lab",
    accelerator: null,
    available: true,
    aliases: [],
    agent: true,
    description: "Only this termiHub disconnects; the agent keeps its sessions",
    run: () => {},
  };

  it("draws no reason element and keeps its whole name in the label", () => {
    const row = rowOf(disconnect);
    expect(row.querySelector(".command-palette__reason")).toBeNull();
    expect(row.querySelector(".command-palette__label")?.textContent).toBe(disconnect.label);
    // Nothing drawn on the row says it; only the screen-reader text does.
    const drawn = Array.from(row.children).filter((child) => !child.classList.contains("sr-only"));
    expect(drawn.map((child) => child.textContent).join("")).not.toContain("the agent keeps");
  });

  it("gives the description to a screen reader and on hover", async () => {
    const row = rowOf(disconnect);
    const describedBy = row.getAttribute("aria-describedby");
    const described = document.getElementById(describedBy!);
    expect(described?.textContent).toBe(
      "Only this termiHub disconnects; the agent keeps its sessions"
    );
    expect(described?.className).toBe("sr-only");
    const name = row.querySelector(
      '[data-testid="command-palette-name-command:disconnect-agent-lab"]'
    )!;
    act(() => {
      // React derives pointerenter from pointerover.
      name.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    await flushAsync();
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toContain("the agent keeps its sessions");
  });
});

describe("PaletteOption: a command that opens the browser says so (#9137)", () => {
  const entries = commandEntries({
    stateLabels: {},
    canBrowseFiles: false,
    canToggleFavorite: false,
    canMoveTab: false,
    canMoveAllTabs: false,
    bulkSelection: [],
    openBulkEdit: () => {},
  });
  const entry = (key: string) => entries.find((e) => e.key === key)!;

  it.each(["command:documentation", "command:release-notes"])(
    "%s draws the shared external mark after its name and says where it goes",
    (key) => {
      const row = rowOf(entry(key));
      const label = row.querySelector(".command-palette__label")!;
      // The one marker Buttons and menu rows draw (#9112), last in the name.
      expect(label.querySelectorAll('[data-testid="external-mark"]')).toHaveLength(1);
      expect(label.lastElementChild?.textContent).toBe(" (opens in browser)");
      expect(row.textContent).toContain(`${entry(key).label} (opens in browser)`);
    }
  );

  it("a command that stays in termiHub draws no mark", () => {
    const row = rowOf(entry("command:about"));
    expect(row.querySelector('[data-testid="external-mark"]')).toBeNull();
    expect(row.textContent).not.toContain("opens in browser");
  });
});

describe("PaletteOption: a blocked command with a way on (#10258)", () => {
  const wayOnRow: PaletteEntry = {
    kind: "command",
    key: "command:jump-prev-prompt",
    label: "Go to previous command",
    accelerator: "Ctrl+Up",
    available: false,
    unavailableReason: "This shell sends no command marks.",
    wayOn: { label: "Open settings", run: () => {} },
    aliases: [],
    run: () => {},
  };

  it("keeps the blocked reason and says what Enter does, visibly, at its end", () => {
    const row = rowOf(wayOnRow);
    expect(row.querySelector(".command-palette__reason")?.textContent).toMatch(/^Blocked · /);
    const hint = row.querySelector(
      '[data-testid="command-palette-way-on-command:jump-prev-prompt"]'
    );
    expect(hint?.textContent).toBe("Enter: open settings");
    // The hint takes the key's place: the key does nothing here either.
    expect(row.textContent).not.toContain("Ctrl+Up");
  });

  it("is not announced as dimmed, and is described by its reason and its way on", () => {
    const row = rowOf(wayOnRow);
    expect(row.getAttribute("aria-disabled")).toBeNull();
    const reason = row.querySelector(".command-palette__reason")!;
    const hint = row.querySelector(".command-palette__way-on")!;
    expect(row.getAttribute("aria-describedby")).toBe(`${reason.id} ${hint.id}`);
    // Still drawn as off.
    expect(row.classList.contains("command-palette__item--disabled")).toBe(true);
  });

  it("a blocked row without a way on draws no hint", () => {
    expect(rowOf(OFF[0]).querySelector(".command-palette__way-on")).toBeNull();
  });
});
