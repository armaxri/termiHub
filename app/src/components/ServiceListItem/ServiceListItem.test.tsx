/**
 * The one row of a service (#6028): the same layout, words, order, keys and
 * accessible names for a tunnel and a file server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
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

let container: HTMLDivElement;
let root: Root;
const onAction = vi.fn<ServiceListItemProps["onAction"]>();

function render(model: ServiceModel, props: Partial<ServiceListItemProps> = {}) {
  act(() => {
    root.render(
      withTooltip(
        <ServiceListItem model={model} tooltip={["a", "b"]} onAction={onAction} {...props} />
      )
    );
  });
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const rowOf = (model: ServiceModel) =>
  q(model.kind === "tunnel" ? "tunnel-item-t" : "server-item-s")!;
const flush = () => act(async () => void (await Promise.resolve()));

/** Every action the row shows, in the order it shows them. */
const onRow = () =>
  Array.from(container.querySelectorAll(".sidebar-list-item__more button")).map((b) =>
    b.getAttribute("aria-label")
  );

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
  it.each([
    ["tunnel", tunnelIn("connected"), "Running", "Reach db through the SSH server"],
    ["server", serverIn("running"), "Running", "Open a folder in a browser"],
    [
      "server",
      serverIn("stopped", { host: { kind: "agent", agentId: "edge" } }),
      "Stopped",
      "Open a folder in a browser",
    ],
  ])(
    "what it is for on its own line, the state alone on its (%s, #6320)",
    (kind, model, state, what) => {
      render(model);
      const purpose = q(`${kind}-purpose-${model.id}`);
      expect(purpose?.textContent).toBe(what);
      expect(purpose?.className).toContain("sidebar-list-item__description");
      expect(q(`${kind}-kind-${model.id}`)?.textContent).toBe(state);
      expect(q(`${kind}-description-${model.id}`)).toBeNull();
    }
  );

  it("the state line says the state and why, nothing else (#6320)", () => {
    render(serverIn("notReachable", { host: { kind: "agent", agentId: "edge" } }));
    const line = q("server-kind-s")!;
    // The queued stop ends the line in words (services-1, #7524).
    expect(line.textContent).toBe("Not reachable · why Stop when back");
    expect(line.contains(q("server-reason-s"))).toBe(true);
    expect(line.textContent).not.toContain("Open a folder in a browser");
    expect(q("server-purpose-s")?.textContent).toBe("Open a folder in a browser");
  });

  it("a file server's protocol, running or not; no type on a tunnel (#5770)", () => {
    render(serverIn("stopped"));
    expect(q("server-technical-s")?.textContent).toBe("HTTP");
    render(tunnelIn("connected"));
    expect(q("tunnel-technical-t")).toBeNull();
  });

  it("the machine in one place, and only when it is another one", () => {
    const edge = { kind: "agent", agentId: "edge" } as const;
    for (const status of ["stopped", "running", "notReachable"] as const) {
      render(serverIn(status, { host: edge }));
      // Always on its own machine line, with its icon; running too (#6326).
      expect(q("server-machine-s")?.textContent).toContain("Edge box");
      expect(q("server-machine-s")?.querySelector("svg")).not.toBeNull();
      expect(q("server-address-on-s")).toBeNull();
      expect(rowOf(serverIn(status)).textContent!.split("Edge box")).toHaveLength(2);
    }
    render(serverIn("running"));
    expect(q("server-machine-s")).toBeNull();
  });

  it("keeps the end of a long machine's name, and all of it for a screen reader", () => {
    const tailOf = (machine: string) => {
      render({ ...serverIn("stopped"), machine });
      const chip = q("server-machine-s")!;
      expect(chip.textContent).toBe(machine);
      return chip.querySelector(".middle-ellipsis__tail")?.textContent;
    };
    // Not cut inside a word (#6076), when there are words, and the tail never
    // starts with the space between them (#6388).
    expect(tailOf("Edge gateway in the Frankfurt rack")).toBe("Frankfurt rack");
    expect(tailOf("Edge gateway, Frankfurt datacenter rack")).toBe("datacenter rack");
    // An id keeps whole segments (#6413): never "urt-rack".
    expect(tailOf("edge-gateway-frankfurt-rack")).toBe("frankfurt-rack");
    expect(tailOf("edge gateway-frankfurt-rack")).toBe("frankfurt-rack");
    // Prose is never cut inside a word (#6388), even when its last word is short.
    expect(tailOf("edge-gateway-frankfurt rack")).toBe("rack");
    expect(tailOf("Edge box")).toBeUndefined();
  });

  it("says the state once to a screen reader: the dot's name", () => {
    const model = serverIn("running");
    render(model);
    expect(q("server-status-s")?.getAttribute("aria-label")).toBe("Running");
    expect(container.querySelector(".service-row__state")?.getAttribute("aria-hidden")).toBe(
      "true"
    );
  });

  it("never tells a state by colour alone", () => {
    for (const status of ["stopped", "waiting", "running", "error", "notReachable"] as const) {
      render(serverIn(status));
      const word = container.querySelector(".service-row__state")?.textContent;
      expect(word).toBeTruthy();
      expect(q("server-status-s")?.getAttribute("title")).toBe(word);
    }
  });

  it("the address with Copy only while it runs, else why not", () => {
    render(tunnelIn("connected"));
    expect(q("tunnel-address-t")?.textContent).toBe("localhost:5432only this computer");
    expect(q("tunnel-copy-address-t")?.getAttribute("aria-label")).toBe("Copy address");
    expect(q("tunnel-reason-t")).toBeNull();
    for (const status of ["waiting", "error", "notReachable", "stopping"] as const) {
      render(tunnelIn(status));
      expect(q("tunnel-address-t")).toBeNull();
      expect(q("tunnel-copy-address-t")).toBeNull();
      expect(q("tunnel-reason-t")?.textContent).toBe("why");
    }
  });

  it("keeps the address on one line, never broken inside the host, Copy beside it (#6117)", () => {
    render(tunnelIn("connected"));
    const code = q("tunnel-address-t")!.querySelector("code")!;
    expect(code.getAttribute("title")).toBe("localhost:5432");
    // A short host is never cut in its middle (#6388).
    expect(code.querySelector('[data-part="host"]')?.textContent).toBe("localhost");
    expect(code.querySelector('[data-part="port"]')?.textContent).toBe(":5432");
    expect(code.querySelector("wbr")).toBeNull();
    expect(code.nextElementSibling?.getAttribute("data-testid")).toBe("tunnel-copy-address-t");
  });

  it("who reaches it, and says so when a copied address works only there", async () => {
    render(serverIn("running", { host: { kind: "agent", agentId: "edge" } }));
    // The machine on its own line above, so nobody pastes it here (#6320, #6326).
    expect(q("server-address-s")?.textContent).toBe("http://localhost:8080");
    expect(q("server-machine-s")?.textContent).toBe("Edge box");
    expect(q("server-address-on-s")).toBeNull();
    expect(q("server-copy-address-s")?.getAttribute("aria-label")).toBe(
      "Copy address (works only on Edge box)"
    );
    await act(async () => q("server-copy-address-s")!.click());
    expect(writeText).toHaveBeenCalledWith("http://localhost:8080");
    const warned = ["Copied. Works only on Edge box"];
    expect(toastSuccess.mock.calls).toEqual([warned]);
    // From the menu, too, and nothing more.
    await openMenu(serverIn("running"));
    await act(async () => q("ctx-copy-url-s")!.click());
    await flush();
    expect(toastSuccess.mock.calls).toEqual([warned, warned]);
  });

  it("no address, and nothing to copy, while nobody knows it", async () => {
    const model = serverIn("running", { bindHost: "0.0.0.0" });
    render(model);
    expect(q("server-address-s")?.textContent).toContain(
      "This computer has no network address now; it appears here once you are connected. Port 8080."
    );
    expect(q("server-copy-address-s")).toBeNull();
    expect(await openMenu(model)).not.toContain(" Copy address");
  });

  it("that anyone may upload", () => {
    render({ ...serverIn("running"), risk: "Anyone on your network can upload" });
    expect(q("server-risk-s")?.textContent).toBe("Anyone on your network can upload");
    // It says who reaches it, so nothing else does.
    expect(q("server-address-s")?.textContent).toBe("http://localhost:8080");
    // Without an address, why there is none is said, too.
    const open = serverIn("running", { bindHost: "0.0.0.0" });
    render({ ...open, risk: "Anyone on your network can upload" });
    expect(q("server-address-s")?.textContent).toContain("no network address now");
    expect(q("server-risk-s")).not.toBeNull();
    render(serverIn("running"));
    expect(q("server-risk-s")).toBeNull();
  });

  it("the remedies beside the reason, each a button", () => {
    const onNextStep = vi.fn();
    const model = serverIn("error");
    const nextSteps = [
      { id: "usePort" as const, label: "Use 8081", port: 8081 },
      { id: "edit" as const, label: "Edit" },
    ];
    render({ ...model, nextSteps }, { onNextStep });
    expect(q("server-reason-s")?.textContent).toBe("why Use 8081 · Edit");
    act(() => q("server-use-port-s")!.click());
    act(() => q("server-edit-port-s")!.click());
    expect(onNextStep.mock.calls.map(([step]) => step)).toEqual(nextSteps);
    expect(onAction).not.toHaveBeenCalled();
  });

  it("a stop that waits for its agent offers Keep running on its state line (#6320, #6326)", () => {
    const onNextStep = vi.fn();
    const model = serverIn("stopping", { host: { kind: "agent", agentId: "edge" } });
    const nextSteps = [
      { id: "keepRunning" as const, label: "Keep running" },
      { id: "connectAgent" as const, label: "Connect" },
    ];
    render({ ...model, nextSteps }, { onNextStep });
    const keep = q("server-keep-running-s")!;
    expect(keep.tagName).toBe("BUTTON");
    expect(keep.className).toContain("ui-btn");
    // Not in the run slot, which holds one icon (#6326).
    expect(q("server-primary-s")).toBeNull();
    expect(q("server-kind-s")?.contains(keep)).toBe(true);
    // Not a second time in the reason.
    expect(q("server-reason-s")?.textContent).toBe("why Connect");
    act(() => keep.click());
    expect(onNextStep).toHaveBeenCalledWith(nextSteps[0]);
  });

  it("a remedy that fails is not an unhandled rejection, and does not select the row", async () => {
    const onClick = vi.fn();
    render(tunnelIn("missingConnection"), {
      onNextStep: () => Promise.reject(new Error("no")),
      rowProps: { onClick },
    });
    expect(q("tunnel-reason-t")?.textContent).toContain("Its SSH connection was deleted.");
    act(() => q("tunnel-choose-connection-t")!.click());
    await flush();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("the icons: a filled square stops; giving up what has not started is a word", () => {
    const button = (model: ServiceModel) => {
      render(model);
      return q("server-primary-s")!.querySelector("button")!;
    };
    const icon = (model: ServiceModel) => {
      const svg = button(model).querySelector("svg")!;
      return `${svg.getAttribute("class")?.match(/lucide-(square|play|rotate-cw)/)?.[1]} ${svg.getAttribute("fill")}`;
    };
    expect(icon(serverIn("running"))).toBe("square currentColor");
    expect(icon(serverIn("notReachable"))).toBe("square currentColor");
    // An outline, like the automations' run button (#6342).
    expect(icon(serverIn("stopped"))).toBe("play none");
    expect(icon(serverIn("error"))).toBe("rotate-cw none");
    for (const [status, label, word] of [
      ["starting", "Cancel start", "Cancel"],
      // Says what it gives up: the start when the agent connects (#6326).
      ["waiting", "Don't start", "Don't start"],
    ] as const) {
      const cancel = button(serverIn(status));
      expect(cancel.textContent).toBe(word);
      // At the end of the state line, not in the one-icon run slot (#6326).
      expect(q("server-kind-s")?.contains(cancel)).toBe(true);
      expect(cancel.querySelector("svg")).toBeNull();
      expect(cancel.getAttribute("aria-label")).toBe(label);
      // A button to look at, like "Keep running", not plain text (#6342).
      expect(cancel.className).toContain("ui-btn--secondary");
    }
  });

  it.each([
    [tunnelIn("error"), "tunnel"],
    [serverIn("error"), "server"],
  ])("labels Retry after an error, on the state line (#6734, %#)", (model, kind) => {
    const id = kind === "tunnel" ? "t" : "s";
    render(model);
    const retry = q(`${kind}-retry-${id}`)!;
    // A word beside the reason's labelled next step, not an unlabelled icon.
    expect(retry.textContent).toBe("Retry");
    expect(retry.querySelector("svg")).not.toBeNull();
    expect(retry.className).toContain("ui-btn--secondary");
    expect(q(`${kind}-kind-${id}`)?.contains(retry)).toBe(true);
    act(() => retry.click());
    expect(onAction).toHaveBeenCalledWith("retry");
  });

  it("an error with a fix: the fix is the button, Retry a quiet word after it (#7874)", () => {
    const onNextStep = vi.fn();
    const nextSteps = [
      { id: "usePort" as const, label: "Use 8081", port: 8081, fix: true },
      { id: "edit" as const, label: "Edit" },
    ];
    render({ ...serverIn("error"), nextSteps }, { onNextStep });
    const fix = q("server-use-port-s")!;
    const retry = q("server-retry-s")!;
    expect(fix.className).toContain("ui-btn--secondary");
    expect(retry.className).not.toContain("ui-btn--secondary");
    expect(retry.textContent).toBe("Retry");
    expect(fix.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Exactly one bordered button on the row.
    expect(rowOf(serverIn("error")).querySelectorAll(".ui-btn--secondary")).toHaveLength(1);
    // The other step stays beside the reason; the fix is not said twice.
    expect(q("server-reason-s")?.textContent).toBe("why Edit");
    act(() => fix.click());
    expect(onNextStep).toHaveBeenCalledWith(nextSteps[0]);
    act(() => retry.click());
    expect(onAction).toHaveBeenCalledWith("retry");
  });

  it("an error without a fix keeps Retry as the button (#7874)", () => {
    const nextSteps = [{ id: "openTerminal" as const, label: "Open a terminal" }];
    render({ ...tunnelIn("error"), nextSteps }, { onNextStep: vi.fn() });
    expect(q("tunnel-retry-t")!.className).toContain("ui-btn--secondary");
    expect(q("tunnel-open-terminal-t")!.className).not.toContain("ui-btn--secondary");
  });

  it("keeps Start and Stop as icons in the run slot", () => {
    for (const status of ["stopped", "running"] as const) {
      render(serverIn(status));
      const button = q("server-primary-s")!.querySelector("button")!;
      expect(button.textContent).toBe("");
      expect(q("server-kind-s")?.contains(button)).toBe(false);
    }
  });

  it("only Copy flashes: a Stop may only have asked", async () => {
    render(serverIn("running"));
    await act(async () => q("server-stop-s")!.click());
    expect(q("server-stop-s")!.className).not.toContain("success");
    await act(async () => q("server-copy-address-s")!.click());
    expect(q("server-copy-address-s")!.className).toContain("success");
  });

  it("the user's description and the extras", () => {
    render(tunnelModel({ ...TUNNEL, description: "Reaches the DB" }, undefined, CONTEXT), {
      extras: <i data-testid="extra" />,
    });
    expect(q("tunnel-description-t")?.textContent).toBe("Reaches the DB");
    // In the place of what its type is for, on its own line (#6320).
    expect(q("tunnel-purpose-t")).toBeNull();
    expect(q("tunnel-kind-t")?.textContent).toBe("Stopped");
    expect(q("extra")).not.toBeNull();
    expect(rowOf(tunnelIn("connected")).getAttribute("aria-description")).toContain("a");
  });
});

describe("what the row offers", () => {
  it("the run control at rest, the rest on hover, all in the model's order", () => {
    render(tunnelIn("connected"));
    expect(q("tunnel-primary-t")?.querySelector("button")?.getAttribute("aria-label")).toBe("Stop");
    expect(onRow()).toEqual(["Activity", "Edit", expect.stringMatching(/^More actions for /)]);
    render(serverIn("running"));
    expect(onRow()).toEqual(["Activity", "Edit", expect.stringMatching(/^More actions for /)]);
  });

  it.each([tunnelIn("connected"), serverIn("running"), serverIn("error"), tunnelIn("waiting")])(
    "both menus offer everything, in the same order and words (%#)",
    async (model) => {
      render(model);
      // Edit… and Delete… are the shared row-menu words (#7908); key hints aside.
      const shared: Partial<Record<string, string>> = { edit: "Edit…", delete: "Delete…" };
      const words = model.actions.map((a) => shared[a.id] ?? a.label);
      const bare = (texts: string[]) =>
        texts.map((text) => text.trim().replace(/(Space|Enter|Delete)$/, ""));
      expect(bare(await openMenu(model))).toEqual(words);
      press(document.querySelector<HTMLElement>("[role=menu]")!, "Escape");
      await flush();
      expect(bare(await openMore(model))).toEqual(words);
    }
  );

  it("no run control where there is nothing to run", () => {
    render(tunnelIn("missingConnection"));
    expect(q("tunnel-primary-t")).toBeNull();
  });

  it("a button runs its action once, and does not select the row", async () => {
    const onClick = vi.fn();
    render(serverIn("running"), { rowProps: { onClick } });
    await act(async () => q("server-stop-s")!.click());
    expect(onAction.mock.calls).toEqual([["stop"]]);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("opens the address in a browser", async () => {
    render(serverIn("running"));
    await openMore(serverIn("running"));
    await act(async () => q("server-more-open-browser-s")!.click());
    await flush();
    expect(openUrl).toHaveBeenCalledWith("http://localhost:8080");
    expect(onAction).not.toHaveBeenCalled();
  });

  it("says that a copy failed", async () => {
    writeText.mockRejectedValueOnce(new Error("no clipboard"));
    render(serverIn("running"));
    await act(async () => q("server-copy-address-s")!.click());
    await flush();
    expect(toastError).toHaveBeenCalledWith("Couldn't copy the address — no clipboard");
    // Nor does the menu say that it was copied.
    writeText.mockRejectedValueOnce(new Error("no clipboard"));
    await openMenu(serverIn("running"));
    await act(async () => q("ctx-copy-url-s")!.click());
    await flush();
    expect(toastError).toHaveBeenCalledTimes(2);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("says it was copied only from the menu, where nothing on screen changes", async () => {
    const model = serverIn("running");
    render(model);
    await openMenu(model);
    await act(async () => q("ctx-copy-url-s")!.click());
    await flush();
    expect(writeText).toHaveBeenCalledWith("http://localhost:8080");
    expect(toastSuccess).toHaveBeenCalledOnce();
  });

  it("a rejected action from a key or the menu is not an unhandled rejection", async () => {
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
    render(model, { rowProps: { onKeyDown: list } });
    const event = press(rowOf(model), key as string);
    expect(onAction.mock.calls).toEqual([[action]]);
    expect(event.defaultPrevented).toBe(true);
    // The list's type-ahead does not get it too.
    expect(list).not.toHaveBeenCalled();
  });

  it("leaves Enter and the arrows to the list, and modified keys alone", () => {
    const list = vi.fn();
    const model = tunnelIn("connected");
    render(model, { rowProps: { onKeyDown: list } });
    press(rowOf(model), "Enter");
    press(rowOf(model), "ArrowDown");
    press(rowOf(model), " ", { ctrlKey: true });
    press(rowOf(model), "Delete", { metaKey: true });
    expect(list).toHaveBeenCalledTimes(4);
    expect(onAction).not.toHaveBeenCalled();
  });

  it("holding Space does not start and stop in turns", () => {
    const model = tunnelIn("disconnected");
    render(model);
    press(rowOf(model), " ");
    press(rowOf(model), " ", { repeat: true });
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it.each([" ", "Enter", "Delete", "x"])("%j on a button inside is the button's", (key) => {
    const list = vi.fn();
    const model = tunnelIn("connected");
    act(() => {
      root.render(
        withTooltip(
          <div onKeyDown={list}>
            <ServiceListItem model={model} tooltip={[]} onAction={onAction} />
          </div>
        )
      );
    });
    const event = press(q("tunnel-edit-t")!, key);
    expect(onAction).not.toHaveBeenCalled();
    // The list would take Enter, edit, and keep the button from being pressed.
    expect(list).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("the arrows on a button inside move in the list", () => {
    const list = vi.fn();
    const model = tunnelIn("connected");
    act(() => {
      root.render(
        withTooltip(
          <div onKeyDown={list}>
            <ServiceListItem model={model} tooltip={[]} onAction={onAction} />
          </div>
        )
      );
    });
    press(q("tunnel-edit-t")!, "ArrowDown");
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("the keys of an open menu stay in it", async () => {
    const list = vi.fn();
    const model = tunnelIn("connected");
    act(() => {
      root.render(
        withTooltip(
          <div onKeyDown={list}>
            <ServiceListItem model={model} tooltip={[]} onAction={onAction} />
          </div>
        )
      );
    });
    await openMore(model);
    press(document.querySelector<HTMLElement>("[role=menu]")!, "ArrowDown");
    await openMenu(model);
    for (const menu of Array.from(document.querySelectorAll<HTMLElement>("[role=menu]")))
      press(menu, "ArrowDown");
    expect(list).not.toHaveBeenCalled();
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
