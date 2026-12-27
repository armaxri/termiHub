/**
 * The one row of a service (#6028), on the shared tree row (#8114): the same
 * look, words, order, keys and accessible names for a tunnel and a file server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { opensInBrowserLabel } from "@/components/ui/ExternalMark";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act, type ReactNode } from "react";
import { createRoot, Root } from "react-dom/client";

const { writeText, openUrl, toastError, toastSuccess } = vi.hoisted(() => ({
  writeText: vi.fn(() => Promise.resolve()),
  openUrl: vi.fn(() => Promise.resolve()),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText }));
vi.mock("@/services/openExternalUrl", () => ({ openExternalUrl: openUrl }));
vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      ...actual.toast,
      error: toastError,
      failure: (f: ToastFailure) => failureTo(toastError, f),
      success: toastSuccess,
    },
  };
});

import { withTooltip } from "@/test/tooltip";
import type { EmbeddedServerConfig, ServerStatus } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelStatus } from "@/types/tunnel";
import { fileServerModel, tunnelModel, type ServiceModel } from "@/utils/serviceModel";
import { serviceItemKey } from "@/store/savedRows";
import { ServiceRunList } from "@/test/serviceRunList";
import { ServiceListItem, type ServiceListItemProps } from "./ServiceListItem";

const CONTEXT = {
  agents: [{ id: "edge", name: "Edge box", config: {} as never }],
  connections: [],
};
const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
const TUNNEL: TunnelConfig = {
  id: "t",
  name: "Shop database",
  sshConnectionId: "shop",
  autoStart: false,
  reconnectOnDisconnect: false,
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 5432, remoteHost: "db", remotePort: 5432 },
  },
};
const SERVER: EmbeddedServerConfig = {
  id: "s",
  name: "Docs",
  serverType: "http",
  rootDirectory: "/srv",
  bindHost: "127.0.0.1",
  port: 8080,
  autoStart: false,
  readOnly: true,
};

const tunnelIn = (status: TunnelStatus, over: Partial<TunnelConfig> = {}) =>
  tunnelModel(
    { ...TUNNEL, ...over },
    { tunnelId: "t", status, error: "why", stats: STATS },
    CONTEXT
  );
const serverIn = (status: ServerStatus, over: Partial<EmbeddedServerConfig> = {}) =>
  fileServerModel(
    { ...SERVER, ...over },
    { serverId: "s", status, error: "why", stats: STATS },
    CONTEXT
  );

/** The list's roving props for a selected row at the list's second level. */
const ROW = { tabIndex: 0, role: "treeitem", "aria-level": 2 };

/** What the kind adds to the tooltip (#8199). */
const KIND = { type: "HTTP", listen: "http://localhost:8080", facts: ["Serves /srv"] };

/** The list around a row, wired as `ServicesSidebar` wires its Space (#9580). */
function RunList({ model, children }: { model: ServiceModel; children: ReactNode }) {
  return <ServiceRunList rowKey={serviceItemKey(model.kind, model.id)}>{children}</ServiceRunList>;
}

let container: HTMLDivElement;
let root: Root;
const onAction = vi.fn<ServiceListItemProps["onAction"]>();

function render(model: ServiceModel, props: Partial<ServiceListItemProps> = {}) {
  act(() => {
    root.render(
      withTooltip(
        <RunList model={model}>
          <ServiceListItem
            model={model}
            tooltip={KIND}
            onAction={onAction}
            rowProps={ROW}
            {...props}
          />
        </RunList>
      )
    );
  });
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const rowOf = (model: ServiceModel) =>
  q(model.kind === "tunnel" ? "tunnel-item-t" : "server-item-s")!;
const flush = () => act(async () => void (await Promise.resolve()));

/** The row's tooltip lines: its accessible description. */
const tipOf = (model: ServiceModel) =>
  (rowOf(model).getAttribute("aria-description") ?? "").split("\n");
/** The row's marks. */
const marksOf = (model: ServiceModel) =>
  Array.from(rowOf(model).querySelectorAll(".tree-row-mark"));

async function openMenu(model: ServiceModel): Promise<string[]> {
  act(() => {
    rowOf(model).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  await flush();
  return Array.from(document.querySelectorAll("[role=menuitem]")).map((i) => i.textContent ?? "");
}

async function openMore(model: ServiceModel): Promise<string[]> {
  const more = q(`${model.kind === "tunnel" ? "tunnel" : "server"}-more-${model.id}`)!;
  act(() => {
    more.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })
    );
  });
  await flush();
  return Array.from(document.querySelectorAll("[role=menuitem]")).map((i) =>
    (i.textContent ?? "").trim()
  );
}

function press(el: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => void el.dispatchEvent(event));
  return event;
}

beforeEach(() => {
  vi.clearAllMocks();
  onAction.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("what the row says", () => {
  it.each([tunnelIn("connected"), serverIn("stopped"), serverIn("error")])(
    "one line: its icon, its name and at most one mark; its actions beside it (%#)",
    (model) => {
      render(model);
      const row = rowOf(model);
      const wrapper = row.parentElement!;
      expect(wrapper.classList.contains("tree-list-row")).toBe(true);
      expect(row.getAttribute("role")).toBe("treeitem");
      const family = model.kind === "tunnel" ? "tunnel" : "server";
      expect(row.querySelector(`svg[data-icon=${family}-${model.type}]`)).not.toBeNull();
      expect(row.querySelector(".connection-tree__label")?.textContent).toBe(model.name);
      expect(marksOf(model).length).toBeLessThanOrEqual(1);
      // No description, state or address line on the row (#8114).
      expect(row.querySelector(".sidebar-list-item__description")).toBeNull();
      for (const button of Array.from(wrapper.querySelectorAll("button")).filter((b) => b !== row))
        expect(button.closest(".ui-row-actions, .connection-tree__more")).not.toBeNull();
    }
  );

  it("its state, what it is for, its address, where and its facts are its tooltip (#8199)", () => {
    const model = serverIn("running", { host: { kind: "agent", agentId: "edge" } });
    render(model);
    const tip = tipOf(model);
    // What the mark says comes first, once.
    expect(tip[0]).toBe("Running");
    expect(tip[1]).toBe("Open a folder in a browser");
    expect(tip.some((line) => /^HTTP · http:\/\/\S+:8080/.test(line))).toBe(true);
    expect(tip).toContain(`Runs on ${model.where.label}`);
    expect(tip[tip.length - 1]).toBe("Serves /srv");
    expect(tip.filter((line) => line.startsWith("Running"))).toHaveLength(1);
    expect(rowOf(model).getAttribute("aria-label")).toBe("Docs, Running");
    // The tooltip and the accessible description are one text.
    expect(rowOf(model).getAttribute("aria-description")).toBe(tip.join("\n"));
  });

  it("a stopped one says no state: its row shows no mark", () => {
    const model = serverIn("stopped");
    render(model);
    expect(tipOf(model)[0]).toBe("Open a folder in a browser");
    expect(tipOf(model)).not.toContain("Stopped");
  });

  it("the user's description in place of what its type is for", () => {
    const model = tunnelModel({ ...TUNNEL, description: "Reaches the DB" }, undefined, CONTEXT);
    render(model);
    expect(tipOf(model)[0]).toBe("Reaches the DB");
    expect(tipOf(model)).not.toContain(model.what);
  });

  it("a stopped one shows no mark, as a closed connection; a running one its dot", () => {
    render(serverIn("stopped"));
    expect(marksOf(serverIn("stopped"))).toEqual([]);
    render(serverIn("running"));
    const mark = q("server-status-s")!;
    expect(mark.querySelector(".status-dot--success")).not.toBeNull();
    expect(mark.getAttribute("aria-label")).toBe("Running");
  });

  it("an error is its mark, with the reason in words", () => {
    for (const status of ["error", "notReachable"] as const) {
      render(tunnelIn(status));
      expect(q("tunnel-reason-t")?.getAttribute("aria-label")).toContain("why");
      expect(marksOf(tunnelIn(status))).toHaveLength(1);
    }
    expect(q("tunnel-reason-t")!.getAttribute("role")).toBe("img");
    render(tunnelIn("error"));
    expect(q("tunnel-reason-t")!.classList.contains("tree-row-mark--error")).toBe(true);
  });

  it("starting and stopping spin", () => {
    render(tunnelIn("connecting"));
    expect(q("tunnel-status-t")?.querySelector(".ui-spinner, [class*=spinner]")).not.toBeNull();
  });

  it("that anyone may upload is the mark of a running one", () => {
    render({ ...serverIn("running"), risk: "Anyone on your network can upload" });
    expect(q("server-risk-s")?.getAttribute("aria-label")).toBe(
      "Anyone on your network can upload"
    );
    expect(tipOf(serverIn("running"))[0]).toBe("Running · Anyone on your network can upload");
  });

  it("one kind's extra: a warning mark, a tooltip line and its menu item", async () => {
    const onSelect = vi.fn();
    const model = tunnelIn("connected");
    render(model, {
      extra: {
        text: "Linked hop is now redundant.",
        testId: "extra",
        action: { label: "Remove hop", testId: "extra-action", onSelect },
      },
    });
    expect(q("extra")?.getAttribute("aria-label")).toBe("Linked hop is now redundant.");
    expect(tipOf(model)[0]).toBe("Running · Linked hop is now redundant.");
    expect((await openMore(model))[0]).toBe("Remove hop");
    act(() => q("extra-action")!.click());
    expect(onSelect).toHaveBeenCalled();
  });
});

describe("what the row offers", () => {
  it("its run control on hover beside the … (Start, Stop, Retry, Cancel)", () => {
    const run = (model: ServiceModel) => {
      render(model);
      const button = rowOf(model).parentElement!.querySelector<HTMLElement>(
        ".connection-tree__connect"
      )!;
      return [
        button.getAttribute("aria-label"),
        button.className.includes("ui-row-actions"),
        button.getAttribute("tabindex"),
      ];
    };
    expect(run(serverIn("stopped"))).toEqual(["Start", true, "-1"]);
    expect(run(serverIn("running"))).toEqual(["Stop", true, "-1"]);
    expect(run(serverIn("error"))).toEqual(["Retry", true, "-1"]);
    expect(run(serverIn("starting"))).toEqual(["Don't start", true, "-1"]);
    expect(run(serverIn("waiting"))).toEqual(["Don't start", true, "-1"]);
  });

  it("Retry and Start are the one icon button of the row, run once", async () => {
    for (const [model, id, action] of [
      [tunnelIn("error"), "tunnel-retry-t", "retry"],
      [serverIn("stopped"), "server-start-s", "start"],
    ] as const) {
      onAction.mockClear();
      render(model);
      const button = q(id)!;
      expect(button.className).toContain("ui-btn--ghost");
      expect(button.textContent).toBe("");
      await act(async () => button.click());
      expect(onAction.mock.calls).toEqual([[action]]);
    }
  });

  it("no run control where there is nothing to run", () => {
    render(tunnelIn("missingConnection"));
    expect(
      rowOf(tunnelIn("missingConnection")).parentElement!.querySelector(".connection-tree__connect")
    ).toBeNull();
  });

  it.each([tunnelIn("connected"), serverIn("running"), serverIn("error"), tunnelIn("waiting")])(
    "both menus offer everything, in the same order and words (%#)",
    async (model) => {
      render(model);
      // Edit… and Delete… are the shared row-menu words (#7908); key hints aside.
      const shared: Partial<Record<string, string>> = { edit: "Edit…", delete: "Delete…" };
      const words = model.actions.flatMap((a) =>
        a.id === "edit"
          ? [shared.edit!]
          : // Open in browser carries the shared browser cue (#9112).
            a.id === "openInBrowser"
            ? [opensInBrowserLabel(a.label)]
            : [shared[a.id] ?? a.label]
      );
      const bare = (texts: string[]) =>
        texts.map((text) => text.trim().replace(/(Space|Enter|Delete)$/, ""));
      expect(bare(await openMenu(model))).toEqual(words);
      press(document.querySelector<HTMLElement>("[role=menu]")!, "Escape");
      await flush();
      expect(bare(await openMore(model))).toEqual(words);
    }
  );

  it("the steps that help come first in its menu, the fix first (#7874)", async () => {
    const onNextStep = vi.fn();
    const nextSteps = [
      { id: "edit" as const, label: "Change the port" },
      { id: "usePort" as const, label: "Use 8081", port: 8081, fix: true },
    ];
    const model = { ...serverIn("error"), nextSteps };
    render(model, { onNextStep });
    const items = await openMore(model);
    // The fix carries the run key (#8415); Retry's hint moves to it.
    expect(items.slice(0, 2)).toEqual(["Use 8081Space", "Change the port"]);
    expect(items).toContain("Retry");
    // Each remedy has the action's icon column (#8415).
    for (const step of ["server-use-port-s", "server-edit-port-s"]) {
      expect(q(step)!.querySelector("svg"), step).not.toBeNull();
    }
    act(() => q("server-use-port-s")!.click());
    await flush();
    expect(onNextStep).toHaveBeenCalledWith(nextSteps[1]);
  });

  it("a failed row's hover action and Space are the fix, when one clears it (#8415)", async () => {
    const onNextStep = vi.fn();
    const fix = { id: "editConnection" as const, label: "Edit connection", fix: true };
    const model = { ...tunnelIn("error"), nextSteps: [fix] };
    render(model, { onNextStep });
    expect(q("tunnel-retry-t")).toBeNull();
    const button = q("tunnel-fix-t")!;
    expect(button.getAttribute("aria-label")).toBe("Edit connection");
    expect(button.className).toContain("connection-tree__connect");
    await act(async () => button.click());
    expect(onNextStep).toHaveBeenCalledWith(fix);
    onNextStep.mockClear();
    press(rowOf(model), " ");
    expect(onNextStep).toHaveBeenCalledWith(fix);
    expect(onAction).not.toHaveBeenCalled();
    // Retry waits in its menu, without the run key.
    expect(await openMore(model)).toContain("Retry");
  });

  it("Retry stays the hover action when nothing else helps (#8415)", () => {
    const model = tunnelIn("error");
    render(model, { onNextStep: vi.fn() });
    expect(q("tunnel-fix-t")).toBeNull();
    expect(q("tunnel-retry-t")!.getAttribute("aria-label")).toBe("Retry");
  });

  it("no service menu says both Edit and Edit… (#8415)", async () => {
    const steps = [
      tunnelModel(
        TUNNEL,
        { tunnelId: "t", status: "connected", stats: { ...STATS, refused: 2, lastRefusedMs: 0 } },
        CONTEXT
      ),
      serverIn("error"),
      tunnelIn("error"),
    ];
    for (const model of steps) {
      render(model, { onNextStep: vi.fn() });
      const items = (await openMore(model)).map((i) => i.replace(/(Space|Enter|Delete)$/, ""));
      expect(items, model.name).not.toContain("Edit");
      press(document.querySelector<HTMLElement>("[role=menu]")!, "Escape");
      await flush();
    }
  });

  it("a stop that waits for its agent offers Keep running in its menu (#6320)", async () => {
    const onNextStep = vi.fn();
    const model = {
      ...serverIn("stopping", { host: { kind: "agent", agentId: "edge" } }),
      nextSteps: [{ id: "keepRunning" as const, label: "Keep running" }],
    };
    render(model, { onNextStep });
    await openMore(model);
    act(() => q("server-keep-running-s")!.click());
    await flush();
    expect(onNextStep).toHaveBeenCalledWith(model.nextSteps[0]);
  });

  it("a remedy that fails is not an unhandled rejection", async () => {
    const model = tunnelIn("missingConnection");
    render(model, { onNextStep: () => Promise.reject(new Error("no")) });
    await openMore(model);
    act(() => q("tunnel-choose-connection-t")!.click());
    await flush();
  });

  it("opens the address in a browser", async () => {
    render(serverIn("running"));
    await openMore(serverIn("running"));
    await act(async () => q("server-more-open-browser-s")!.click());
    await flush();
    expect(openUrl).toHaveBeenCalledWith("http://localhost:8080");
    expect(onAction).not.toHaveBeenCalled();
  });

  it("copies the address from its menu, and says where it works", async () => {
    render(serverIn("running", { host: { kind: "agent", agentId: "edge" } }));
    await openMenu(serverIn("running"));
    await act(async () => q("ctx-copy-url-s")!.click());
    await flush();
    expect(writeText).toHaveBeenCalledWith("http://localhost:8080");
    expect(toastSuccess.mock.calls).toEqual([["Copied. Works only on Edge box"]]);
  });

  it("says that a copy failed", async () => {
    writeText.mockRejectedValueOnce(new Error("no clipboard"));
    render(serverIn("running"));
    await openMenu(serverIn("running"));
    await act(async () => q("ctx-copy-url-s")!.click());
    await flush();
    expect(toastError).toHaveBeenCalledWith("Couldn't copy the address — no clipboard");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("a running row's second hover action copies its address (#8416)", async () => {
    const model = tunnelIn("connected");
    render(model);
    const copy = q("tunnel-copy-address-t")!;
    expect(copy.getAttribute("aria-label")).toBe("Copy address");
    expect(copy.className).toContain("ui-row-actions");
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledWith(model.address!.copy);
    expect(toastSuccess).toHaveBeenCalled();
    // Not on a row that does not run, nor where the menu offers no Copy.
    render(tunnelIn("disconnected"));
    expect(q("tunnel-copy-address-t")).toBeNull();
    render({ ...model, actions: model.actions.filter((a) => a.id !== "copyAddress") });
    expect(q("tunnel-copy-address-t")).toBeNull();
  });

  it("no Copy while nobody knows its address", async () => {
    const model = serverIn("running", { bindHost: "0.0.0.0" });
    render(model);
    expect(await openMenu(model)).not.toContain(" Copy address");
  });

  it("a rejected action from a key is not an unhandled rejection", async () => {
    onAction.mockRejectedValue(new Error("no"));
    const model = serverIn("stopped");
    render(model);
    press(rowOf(model), " ");
    await flush();
    expect(onAction).toHaveBeenCalledWith("start");
  });
});

describe("keys on the focused row", () => {
  it.each([
    [tunnelIn("disconnected"), " ", "start"],
    [tunnelIn("connected"), " ", "stop"],
    [serverIn("waiting"), " ", "stopWaiting"],
    [serverIn("error"), " ", "retry"],
    [tunnelIn("connected"), "Delete", "delete"],
    [serverIn("stopped"), "Delete", "delete"],
  ])("%#: %s does %s", (model, key, action) => {
    const list = vi.fn();
    act(() => {
      root.render(
        withTooltip(
          <div onKeyDown={list}>
            <RunList model={model}>
              <ServiceListItem model={model} tooltip={KIND} onAction={onAction} rowProps={ROW} />
            </RunList>
          </div>
        )
      );
    });
    const event = press(rowOf(model), key as string);
    expect(onAction.mock.calls).toEqual([[action]]);
    expect(event.defaultPrevented).toBe(true);
    // The list's type-ahead does not get it too.
    expect(list).not.toHaveBeenCalled();
  });

  it("leaves Enter and the arrows to the list, and modified keys alone", () => {
    const list = vi.fn();
    const model = tunnelIn("connected");
    act(() => {
      root.render(
        withTooltip(
          <div onKeyDown={list}>
            <RunList model={model}>
              <ServiceListItem model={model} tooltip={KIND} onAction={onAction} rowProps={ROW} />
            </RunList>
          </div>
        )
      );
    });
    press(rowOf(model), "Enter");
    press(rowOf(model), "ArrowDown");
    press(rowOf(model), " ", { ctrlKey: true });
    press(rowOf(model), "Delete", { metaKey: true });
    expect(list).toHaveBeenCalledTimes(4);
    expect(onAction).not.toHaveBeenCalled();
  });

  it("has no Space of its own: the list runs it (#9580)", () => {
    const list = vi.fn();
    const model = tunnelIn("disconnected");
    act(() => {
      root.render(
        withTooltip(
          <div onKeyDown={list}>
            <ServiceListItem model={model} tooltip={KIND} onAction={onAction} rowProps={ROW} />
          </div>
        )
      );
    });
    const event = press(rowOf(model), " ");
    expect(event.defaultPrevented).toBe(false);
    expect(list).toHaveBeenCalledTimes(1);
    expect(onAction).not.toHaveBeenCalled();
  });

  it("holding Space does not start and stop in turns", () => {
    const model = tunnelIn("disconnected");
    render(model);
    press(rowOf(model), " ");
    press(rowOf(model), " ", { repeat: true });
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("announces them, and only those that act", () => {
    render(tunnelIn("connected"));
    expect(rowOf(tunnelIn("connected")).getAttribute("aria-keyshortcuts")).toBe(
      "Space Enter Delete"
    );
    render(tunnelIn("missingConnection"));
    expect(rowOf(tunnelIn("connected")).getAttribute("aria-keyshortcuts")).toBe("Enter Delete");
  });

  it("a double click edits", () => {
    const model = serverIn("stopped");
    render(model);
    act(() => {
      rowOf(model).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(onAction).toHaveBeenCalledWith("edit");
  });
});

describe("one-word marks (#8146)", () => {
  it.each([
    [
      "unlinked",
      tunnelIn("missingConnection"),
      "Unlinked",
      /^Unlinked · Its SSH connection was deleted/,
    ],
    ["waiting", serverIn("waiting"), "Waiting", /^Waiting/],
    ["not reachable", serverIn("notReachable"), "Offline", /^Offline/],
    ["not reachable tunnel", tunnelIn("notReachable"), "Offline", /^Offline/],
  ])("%s shows one word; the phrase is its tooltip", (_name, model, word, said) => {
    render(model);
    const mark = container.querySelector<HTMLElement>(".tree-row-mark")!;
    expect(mark.textContent).toBe(word);
    expect(mark.getAttribute("aria-label")).toMatch(said);
  });
});

describe("each state has its own mark, never a colour alone (#8414)", () => {
  const AGENT = { host: { kind: "agent" as const, agentId: "edge" } };
  const owedStop = () =>
    tunnelModel(
      { ...TUNNEL, ...AGENT },
      { tunnelId: "t", status: "stopping", cause: "agentOffline", error: "away", stats: STATS },
      { ...CONTEXT, agents: [{ ...CONTEXT.agents[0], connectionState: "disconnected" }] }
    );

  it.each([
    ["starting", tunnelIn("connecting"), "Starting", true],
    ["reconnecting", tunnelIn("reconnecting"), "Reconnecting", true],
    ["stopping", tunnelIn("stopping"), "Stopping", true],
    ["a stop that waits for its agent", owedStop(), "Pending", false],
  ])("%s says its word at rest", (_name, model, word, spins) => {
    render(model);
    const mark = q("tunnel-status-t")!;
    expect(mark.textContent).toBe(word);
    expect(mark.getAttribute("aria-label")).toMatch(new RegExp(`^${word}`));
    expect(mark.querySelector(".ui-spinner, [class*=spinner]") !== null).toBe(spins);
  });

  it("a reconnecting row keeps the try in its tooltip", () => {
    const model = tunnelModel(
      TUNNEL,
      { tunnelId: "t", status: "reconnecting", error: "Try 3 of 10 at 14:32:08.", stats: STATS },
      CONTEXT
    );
    render(model);
    expect(q("tunnel-status-t")!.getAttribute("aria-label")).toBe(
      "Reconnecting · Try 3 of 10 at 14:32:08."
    );
  });

  it("a running tunnel whose target refuses draws the warning mark, not the dot", () => {
    const model = tunnelModel(
      TUNNEL,
      {
        tunnelId: "t",
        status: "connected",
        stats: { ...STATS, refused: 3, lastRefusedMs: 0 },
      },
      CONTEXT
    );
    render(model);
    const mark = q("tunnel-reason-t")!;
    expect(mark.classList.contains("tree-row-mark--warning")).toBe(true);
    expect(mark.querySelector("[data-icon=warning]")).not.toBeNull();
    expect(mark.getAttribute("aria-label")).toMatch(/^db:5432 refused the connection/);
    expect(rowOf(model).querySelector(".status-dot")).toBeNull();
  });

  it("a chained pair that does not work here draws the warning mark", () => {
    const model = tunnelModel(
      { ...TUNNEL, ...AGENT },
      { tunnelId: "t", status: "connected", stats: STATS },
      CONTEXT,
      { role: "parent", status: "degraded" }
    );
    render(model);
    const mark = q("tunnel-reason-t")!;
    expect(mark.querySelector("[data-icon=warning]")).not.toBeNull();
    expect(rowOf(model).querySelector(".status-dot")).toBeNull();
  });

  it("a stopped one that starts by itself says Auto; one that does not, nothing", () => {
    const auto = tunnelIn("disconnected", { autoStart: true });
    render(auto);
    const mark = q("tunnel-starts-by-t")!;
    expect(mark.textContent).toBe("Auto");
    expect(mark.getAttribute("aria-label")).toBe("Auto · Stopped · starts with termiHub");
    render(tunnelIn("disconnected"));
    expect(marksOf(tunnelIn("disconnected"))).toEqual([]);
  });
});
