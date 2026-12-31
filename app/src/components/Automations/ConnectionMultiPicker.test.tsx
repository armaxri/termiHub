/**
 * The shared multi-select connection picker of triggers and schedules (#9305):
 * search, folder groups with an "all in this folder" box, a bounded list, the
 * chosen names shown, deleted connections still removable, and a line about
 * agent connections.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";
import type { ConnectionFolder, SavedConnection } from "@/types/connection";

let mockFolders: ConnectionFolder[] = [];
let mockAgents: { id: string; name: string }[] = [];

vi.mock("@/store/useProjectedConnections", () => ({
  useProjectedConnections: () => ({ connections: [], folders: mockFolders }),
}));
vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({
    remoteAgents: mockAgents,
    agentDefinitions: {},
    agentSessions: {},
    agentFolders: {},
  }),
}));

import { ConnectionMultiPicker } from "./ConnectionMultiPicker";

let container: HTMLDivElement;
let root: Root;
let onChange: ReturnType<typeof vi.fn<(ids: string[]) => void>>;

function folder(id: string, name: string, parentId: string | null = null): ConnectionFolder {
  return { id, name, parentId, isExpanded: false } as ConnectionFolder;
}

function conn(
  id: string,
  name: string,
  folderId: string | null = null,
  host = ""
): SavedConnection {
  return {
    id,
    name,
    folderId,
    config: { type: "ssh", config: host ? { host } : {} },
  } as unknown as SavedConnection;
}

const CONNECTIONS = [
  conn("top", "scratch"),
  conn("p1", "prod", "fa", "alpha.example.com"),
  conn("p2", "db", "fa", "db.alpha.example.com"),
  conn("b1", "prod", "fb", "beta.example.com"),
];

/** A controlled host, so ticks show up like they do in the editors. */
function Host({ initial }: { initial: string[] }) {
  const [selected, setSelected] = useState(initial);
  return (
    <ConnectionMultiPicker
      connections={CONNECTIONS}
      selected={selected}
      onChange={(ids) => {
        onChange(ids);
        setSelected(ids);
      }}
      testIdPrefix="t"
      aria-label="Connections"
    />
  );
}

function render(initial: string[] = []) {
  act(() => root.render(<Host initial={initial} />));
}

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function box(testId: string): HTMLButtonElement {
  return q(testId) as HTMLButtonElement;
}

function typeSearch(value: string) {
  const input = q("t-search") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  mockFolders = [folder("fa", "Alpha"), folder("fb", "Beta"), folder("fc", "Empty", "fa")];
  mockAgents = [];
  onChange = vi.fn<(ids: string[]) => void>();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ConnectionMultiPicker (#9305)", () => {
  it("names each row's kind as the palette does, never the raw type id (#9945)", () => {
    render();
    const kinds = [...container.querySelectorAll(".ui-pick-row__kind")].map((k) => k.textContent);
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds.every((k) => k === "SSH")).toBe(true);
  });

  it("draws a connection without a type with no kind, not a crash (#9945)", () => {
    const untyped = { id: "u", name: "odd", folderId: null, config: {} } as SavedConnection;
    act(() =>
      root.render(
        <ConnectionMultiPicker
          connections={[untyped]}
          selected={[]}
          onChange={onChange}
          testIdPrefix="t"
          aria-label="Connections"
        />
      )
    );
    expect(box("t-u")).not.toBeNull();
    expect(container.querySelector(".ui-pick-row__kind")).toBeNull();
  });

  it("groups connections under their folders, top-level ones first", () => {
    render();
    expect(q("t-folder-fa-label")?.textContent).toBe("Alpha");
    expect(q("t-folder-fb-label")?.textContent).toBe("Beta");
    expect(q("t-folder-fa")!.contains(box("t-p1"))).toBe(true);
    expect(q("t-folder-fb")!.contains(box("t-b1"))).toBe(true);
    expect(q("t-folder-fa")!.contains(box("t-top"))).toBe(false);
    // A folder with nothing to pick draws no group.
    expect(q("t-folder-fc")).toBeNull();
    // Two "prod" rows tell themselves apart by their host.
    expect(q("t-folder-fa")!.textContent).toContain("alpha.example.com");
  });

  it("draws a folder as the shared folder row: icon, box, connections indented (#9664)", () => {
    render();
    const group = q("t-folder-fa")!;
    expect(group.classList.contains("ui-pick-folder")).toBe(true);
    expect(group.querySelector(".ui-pick-folder__head svg.ui-pick-folder__icon")).not.toBeNull();
    // The connections sit in the folder's indented child list.
    expect(q("t-folder-fa-children")!.contains(box("t-p1"))).toBe(true);
    expect(q("t-folder-fa-children")!.contains(box("t-p2"))).toBe(true);
  });

  it("filters by name, by host and by folder name", () => {
    render();
    typeSearch("beta.example");
    expect(q("t-b1")).not.toBeNull();
    expect(q("t-p1")).toBeNull();
    expect(q("t-top")).toBeNull();

    typeSearch("scratch");
    expect(q("t-top")).not.toBeNull();
    expect(q("t-p1")).toBeNull();

    typeSearch("Alpha");
    expect(q("t-p1")).not.toBeNull();
    expect(q("t-p2")).not.toBeNull();
    expect(q("t-b1")).toBeNull();
  });

  it("says when nothing matches", () => {
    render();
    typeSearch("zzz-nothing");
    expect(q("t-no-match")?.textContent).toContain("No connections match");
  });

  it("ticks one connection, keeping the saved id list shape", () => {
    render(["b1"]);
    act(() => box("t-p1").click());
    expect(onChange).toHaveBeenLastCalledWith(["b1", "p1"]);
    act(() => box("t-b1").click());
    expect(onChange).toHaveBeenLastCalledWith(["p1"]);
  });

  it("ticks and clears every connection of a folder with its box", () => {
    render(["b1"]);
    act(() => box("t-folder-fa-check").click());
    expect(onChange).toHaveBeenLastCalledWith(["b1", "p1", "p2"]);
    expect(box("t-folder-fa-check").getAttribute("aria-checked")).toBe("true");
    act(() => box("t-folder-fa-check").click());
    expect(onChange).toHaveBeenLastCalledWith(["b1"]);
  });

  it("shows a partly ticked folder as mixed", () => {
    render(["p1"]);
    expect(box("t-folder-fa-check").getAttribute("aria-checked")).toBe("mixed");
  });

  it("names the chosen connections above the list", () => {
    render(["p1", "top"]);
    const chosen = q("t-chosen")!.textContent!;
    expect(chosen).toContain("2 of 4 connections selected");
    expect(chosen).toContain("scratch");
    expect(chosen).toContain("prod");
  });

  it("keeps deleted ids named and removable", () => {
    render(["gone-1", "p1"]);
    expect(q("t-deleted-0")).not.toBeNull();
    act(() => (q("t-deleted-remove-0") as HTMLButtonElement).click());
    expect(onChange).toHaveBeenLastCalledWith(["p1"]);
    expect(q("t-deleted-0")).toBeNull();
  });

  it("says agent connections can't be chosen, only when agents exist", () => {
    render();
    expect(q("t-agents")).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    mockAgents = [{ id: "a1", name: "Build agent" }];
    render();
    expect(q("t-agents")?.textContent).toContain("remote agents");
  });

  it("bounds the list with its own scroll", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "ConnectionMultiPicker.css"),
      "utf8"
    );
    const rule = /\.connection-multi-picker__list\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/max-height:\s*var\(--menu-list-max-height\)/);
    expect(rule).toMatch(/overflow-y:\s*auto/);
  });
});
