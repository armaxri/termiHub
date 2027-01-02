/** The file server's editor tab (#6028, slice 7). */
import { serviceItemKey, useSavedRows } from "@/store/savedRows";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { expectInfoIcon, expectNoIcon, expectOwnStatusRow } from "@/test/editorFootStatus";

const { openFolder } = vi.hoisted(() => ({ openFolder: vi.fn() }));
const platform = vi.hoisted(() => ({ current: "linux" as "linux" | "macos" | "windows" }));
vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  getPlatform: () => platform.current,
}));
vi.mock("@/services/nativeDialog", () => ({ open: openFolder }));
vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() =>
    Promise.resolve([
      { name: "Loopback", addr: "127.0.0.1" },
      { name: "All interfaces", addr: "0.0.0.0" },
      { name: "en0", addr: "192.168.1.20" },
    ])
  ),
  listAgentAddresses: vi.fn(() =>
    Promise.resolve({ supported: true, addresses: [{ name: "eth0", addr: "10.1.2.3" }] })
  ),
}));
vi.mock("@/components/RunLocationSelect", () => ({
  RunLocationSelect: (props: {
    value: { kind: string };
    onChange: (host: object) => void;
    "data-testid"?: string;
  }) => (
    <div data-testid={props["data-testid"]} data-value={props.value.kind}>
      <button
        aria-label="agent"
        data-testid="pick-agent"
        onClick={() => props.onChange({ kind: "agent", agentId: "a1" })}
      />
      <button
        aria-label="this"
        data-testid="pick-this"
        onClick={() => props.onChange({ kind: "thisComputer" })}
      />
    </div>
  ),
}));

import { toast } from "@/components/ui";
import { listAgentAddresses, listNetworkInterfaces } from "@/services/embeddedServerApi";
import { useAppStore } from "@/store/appStore";
import { seedAgentsRegion, setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { checkA11y } from "@/test/axe";
import {
  byTestId,
  pressEscape,
  typeInto,
  typeIntoElement,
  unsavedPromptOpen,
} from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import {
  expectSecretStaysInMemory,
  hydrateInDestination,
  moveTabs,
  seedSingleTab,
} from "@/test/formDraftMove";
import { seedLayoutState } from "@/test/layoutState";
import { withTooltip } from "@/test/tooltip";
import type { EmbeddedServerConfig, ServerStatus } from "@/types/embeddedServer";
import type { ServerEditorMeta, TerminalTab } from "@/types/terminal";
import { clearEditorBuffers, readFormDraft } from "@/utils/editorBufferRegistry";
import { useEditorViews } from "./editorView";
import { FileServerEditor } from "./FileServerEditor";

const TAB = "tab-1";
const PANEL = "panel-1";
const DOCS: EmbeddedServerConfig = {
  id: "srv-1",
  name: "Docs",
  serverType: "http",
  rootDirectory: "/srv/docs",
  bindHost: "127.0.0.1",
  port: 8080,
  autoStart: false,
  readOnly: true,
  directoryListing: true,
};

const toastError = vi.spyOn(toast, "error");

let container: HTMLDivElement;
let root: Root;
const actions = {
  saveEmbeddedServer: vi.fn(async (_config: EmbeddedServerConfig) => {}),
  startEmbeddedServer: vi.fn(async (_id: string) => {}),
  restartEmbeddedServer: vi.fn(async (_id: string) => {}),
  closeTab: vi.fn(),
};

/** `parent` is the element the editor renders under: a new one re-mounts it (#9227). */
async function render(meta: Partial<ServerEditorMeta> = {}, tabId = TAB, parent = "panel-1") {
  await act(async () =>
    root.render(
      withTooltip(
        <div key={parent}>
          <FileServerEditor
            key={tabId}
            tabId={tabId}
            meta={{ serverId: null, ...meta }}
            isVisible={true}
          />
        </div>
      )
    )
  );
  await flushAsync();
}

function seed(servers: EmbeddedServerConfig[], status?: ServerStatus) {
  const stats = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
  useAppStore.setState({
    embeddedServers: servers,
    embeddedServerStates: status
      ? Object.fromEntries(servers.map(({ id }) => [id, { serverId: id, status, stats }]))
      : {},
  });
}

const field = (name: string) => byTestId(`server-dialog-${name}`);
const press = async (name: string) => {
  await act(async () => field(name)!.click());
  await flushAsync();
};
const type = (name: string, value: string) => typeInto(`server-dialog-${name}`, value);
const note = () => byTestId("server-editor-note")?.textContent;
const saved = () => actions.saveEmbeddedServer.mock.calls[0][0];
const checked = (name: string) => field(name)?.getAttribute("aria-checked");

setupAgentsRegion();

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  clearEditorBuffers();
  useAppStore.setState({ ...useAppStore.getInitialState(), ...actions });
  seedAgentsRegion({ remoteAgents: [{ id: "a1", name: "Build server", config: {} } as never] });
  seedLayoutState({
    rootPanel: {
      type: "leaf",
      id: PANEL,
      tabs: [{ id: TAB }],
      activeTabId: TAB,
    } as never,
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState(useAppStore.getInitialState());
});

describe("a new one", () => {
  it("is named by what it is for, and asks for the folder first", async () => {
    await render({ serverType: "http" });
    expect(byTestId("server-editor-title")?.textContent).toBe("Open it in a browser");
    expect(byTestId("server-editor")?.textContent).toContain("New service · Web server (HTTP)");
    expect(document.activeElement).toBe(field("root"));
    const order = [
      "root",
      "port",
      "bind-here",
      "dirlisting",
      "signin",
      "name",
      "description",
      "autostart",
      "save-start",
    ].map((name) => field(name)!);
    for (let i = 1; i < order.length; i += 1) {
      const follows = order[i - 1].compareDocumentPosition(order[i]);
      expect(follows & Node.DOCUMENT_POSITION_FOLLOWING, String(i)).toBeTruthy();
    }
  });

  it("saves, and closes its tab without a toast (#5859)", async () => {
    await render({ serverType: "ftp" });
    type("root", "/srv/fw");
    type("description", "  Lab   firmware ");
    expect((field("description") as HTMLInputElement).maxLength).toBe(80);
    await press("save");
    expect(saved()).toMatchObject({
      name: "fw",
      description: "Lab firmware",
      serverType: "ftp",
      rootDirectory: "/srv/fw",
      bindHost: "127.0.0.1",
      port: 2121,
      readOnly: true,
      ftpAuth: { type: "anonymous" },
      host: { kind: "thisComputer" },
    });
    expect(saved().id).not.toBe("");
    // Its row in Services is marked as just saved (#8029).
    expect(useSavedRows.getState().saved.services?.id).toBe(
      serviceItemKey("fileServer", saved().id)
    );
    expect(actions.closeTab).toHaveBeenCalledWith(TAB, PANEL);
    expect(actions.startEmbeddedServer).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("saves into the folder it was made from (#9823)", async () => {
    await render({ serverType: "http", folderId: "shares" });
    type("root", "/srv/fw");
    await press("save");
    expect(saved().folderId).toBe("shares");
  });

  it("is started by its primary button, and by Enter", async () => {
    await render();
    type("root", "/srv/fw");
    expect(field("save-start")?.className).toContain("primary");
    act(
      () =>
        void field("root")!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
        )
    );
    await flushAsync();
    expect(actions.startEmbeddedServer).toHaveBeenCalledWith(saved().id);
    expect(actions.closeTab).toHaveBeenCalled();
  });

  it("is saved, not started, by Ctrl+S from any field (#10061)", async () => {
    await render();
    type("root", "/srv/fw");
    const root = field("root") as HTMLInputElement;
    act(() => root.focus());
    const ev = new KeyboardEvent("keydown", {
      key: "s",
      code: "KeyS",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => void root.dispatchEvent(ev));
    await flushAsync();
    expect(ev.defaultPrevented).toBe(true);
    expect(saved().rootDirectory).toBe("/srv/fw");
    expect(actions.startEmbeddedServer).not.toHaveBeenCalled();
  });

  it("says when it did not start, and when it was not saved", async () => {
    actions.startEmbeddedServer.mockRejectedValueOnce(new Error("no"));
    await render();
    type("root", "/srv/fw");
    await press("save-start");
    expect(toastError).toHaveBeenCalledWith("Couldn't start “fw”", { description: "no" });
    actions.closeTab.mockClear();
    actions.saveEmbeddedServer.mockRejectedValueOnce(new Error("disk full"));
    await press("save");
    expect(actions.closeTab).not.toHaveBeenCalled();
    // The async Button's failure toast: a literal title, the error as its reason (#7012).
    expect(toastError).toHaveBeenLastCalledWith(
      "Couldn't complete that action",
      expect.objectContaining({ description: "disk full" })
    );
  });

  it("says what is missing beside Save, and at the field once it is tried (#5917)", async () => {
    await render({ serverType: "tftp" });
    expect(note()).toBe("Still needed: the folder, who can open it");
    expect(field("save-start")?.getAttribute("aria-disabled")).toBe("true");
    expect(byTestId("server-editor")?.textContent).not.toContain("Choose the folder to share.");
    await press("save-start");
    expect(actions.saveEmbeddedServer).not.toHaveBeenCalled();
    expect(byTestId("server-editor")?.textContent).toContain("Choose the folder to share.");
    expect(byTestId("server-editor")?.textContent).toContain("Choose who can open it.");
    expect(document.activeElement).toBe(field("root"));
    type("root", "/srv/fw");
    await press("bind-network");
    expect(note()).toBe("Starts only when you start it.");
    type("port", "");
    expect(note()).toBe("Still needed: the port");
    expect((field("port") as HTMLInputElement).value).toBe("");
  });

  it("takes the chosen folder, and is named after it until a name is typed (#10150)", async () => {
    await render();
    openFolder.mockResolvedValueOnce("C:\\share\\Firmware files\\");
    await press("root-choose");
    expect(openFolder).toHaveBeenCalledWith({ directory: true, multiple: false });
    expect((field("root") as HTMLInputElement).value).toBe("C:\\share\\Firmware files\\");
    const name = () => field("name") as HTMLInputElement;
    expect(name().value).toBe("");
    expect(name().placeholder).toBe("Firmware files");
    expect(byTestId("server-editor")?.textContent).toContain(
      "Named after the folder until you type a name."
    );
    openFolder.mockResolvedValueOnce("/srv/other");
    await press("root-choose");
    expect(name().placeholder).toBe("other");
    openFolder.mockResolvedValueOnce(null);
    await press("root-choose");
    expect((field("root") as HTMLInputElement).value).toBe("/srv/other");
    expect(note()).toBe("Starts only when you start it.");
    expect(toastError).not.toHaveBeenCalled();
  });

  it("follows a typed folder while no name is typed, and saves it (#10150)", async () => {
    await render();
    type("root", "/srv/fw");
    const name = () => field("name") as HTMLInputElement;
    expect(name().value).toBe("");
    expect(name().placeholder).toBe("fw");
    type("root", "/srv/images");
    expect(name().placeholder).toBe("images");
    await press("save");
    expect(saved().name).toBe("images");
  });

  it("keeps a typed name, and brings the folder's back when it is cleared (#10150)", async () => {
    await render();
    type("root", "/srv/fw");
    type("name", "Firmware");
    type("root", "/srv/images");
    expect((field("name") as HTMLInputElement).value).toBe("Firmware");
    expect(byTestId("server-editor")?.textContent).not.toContain("Named after the folder");
    type("name", "");
    expect((field("name") as HTMLInputElement).placeholder).toBe("images");
  });

  it("is named uniquely among the other services (#10150)", async () => {
    seed([DOCS, { ...DOCS, id: "srv-2", name: "fw" }]);
    act(() =>
      useAppStore.setState({
        tunnels: [
          {
            id: "t-1",
            name: "FW 2",
            sshConnectionId: "ssh-1",
            tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
            autoStart: false,
            reconnectOnDisconnect: false,
          },
        ],
      })
    );
    await render();
    type("root", "/srv/fw");
    expect((field("name") as HTMLInputElement).placeholder).toBe("fw 3");
    await press("save");
    expect(saved().name).toBe("fw 3");
  });

  it("of a saved one is not counted against itself (#10150)", async () => {
    seed([{ ...DOCS, name: "docs" }]);
    await render({ serverId: DOCS.id });
    type("name", "");
    expect((field("name") as HTMLInputElement).placeholder).toBe("docs");
  });

  it("can be changed to another kind, which keeps what was chosen", async () => {
    await render({ serverType: "http" });
    expect(field("proto-ftp")).toBeNull();
    await act(async () => byTestId("server-editor-change-type")!.click());
    expect(byTestId("server-editor-change-type")).toBeNull();
    await press("proto-tftp");
    expect(byTestId("server-editor-title")?.textContent).toBe("Give files to a device");
    expect((field("port") as HTMLInputElement).value).toBe("6969");
    expect(checked("bind-here")).toBe("false");
    expect(field("signin")).toBeNull();
    expect(field("dirlisting")).toBeNull();
    // Chosen now, although it is another kind's preset.
    await press("bind-here");
    await press("proto-ftp");
    await press("proto-tftp");
    expect(checked("bind-here")).toBe("true");
    await press("bind-network");
    await press("proto-ftp");
    expect(checked("bind-network")).toBe("true");
    expect(field("signin")).not.toBeNull();
  });

  it("says in plain words what decides between the kinds (#6036)", async () => {
    await render();
    await act(async () => byTestId("server-editor-change-type")!.click());
    const card = (kind: string) => field(`proto-${kind}`)!.closest("label")?.textContent ?? "";
    expect(card("http") || field("proto-http")!.textContent).toContain(
      "Web server (HTTP). Anyone with a browser; nothing to install"
    );
  });
});

describe("who can open it", () => {
  it("is said in words, with the address that comes out of it", async () => {
    await render({ serverType: "http" });
    expect(checked("bind-here")).toBe("true");
    expect(field("address-preview")?.textContent).toBe(
      "Address: http://localhost:8080 · only this computer"
    );
    expect(field("warning")).toBeNull();
    await press("bind-network");
    expect(field("address-preview")?.textContent).toBe(
      "Address: http://192.168.1.20:8080 · anyone on your network"
    );
    expect(field("warning")?.textContent).toContain("Anyone on your network can get these files.");
    await press("signin");
    expect(field("warning")?.textContent).toContain("They need the password.");
    type("port", "");
    expect(field("address-preview")).toBeNull();
  });

  it("warns of uploads only while they are allowed", async () => {
    await render({ serverType: "ftp" });
    expect(checked("can-download")).toBe("true");
    await press("bind-network");
    expect(field("warning")?.textContent).not.toContain("put files there");
    await press("can-upload");
    expect(field("warning")?.textContent).toContain("change them and put files there");
    type("root", "/srv/inbox");
    await press("save");
    expect(saved()).toMatchObject({ bindHost: "0.0.0.0", readOnly: false });
  });

  it("can be one address of this computer", async () => {
    await render();
    type("root", "/srv/docs");
    await press("bind-address");
    expect(field("address")?.getAttribute("data-value")).toBe("192.168.1.20");
    expect(field("warning")?.textContent).toContain("Anyone who reaches 192.168.1.20");
    await press("save");
    expect(saved().bindHost).toBe("192.168.1.20");
  });

  it("offers no address when this computer has none", async () => {
    vi.mocked(listNetworkInterfaces).mockRejectedValue(new Error("no"));
    await render();
    expect(field("bind-network")).not.toBeNull();
    expect(field("bind-address")).toBeNull();
    vi.mocked(listNetworkInterfaces).mockResolvedValue([{ name: "en0", addr: "192.168.1.20" }]);
  });

  it("says that no device reaches a private one", async () => {
    await render({ serverType: "tftp" });
    await press("bind-here");
    expect(field("address-preview")?.textContent).toContain("no device can reach it");
  });

  it("on an agent is about that machine, whose address is typed (F-8)", async () => {
    await render();
    type("root", "/srv/docs");
    await act(async () => byTestId("pick-agent")!.click());
    expect(field("root-choose")).toBeNull();
    expect(byTestId("server-editor")?.textContent).toContain("A folder on that machine");
    expect(byTestId("server-dialog-bind")?.textContent).toContain("Only that machine");
    expect(byTestId("server-dialog-bind")?.textContent).toContain(
      "Anyone who reaches that machine"
    );
    await press("bind-address");
    expect(field("address")?.tagName).toBe("INPUT");
    expect(note()).toBe("Still needed: the address");
    await press("save");
    // Once, at the field that is empty.
    const said = byTestId("server-editor")!.textContent!.split("Choose who can open it.");
    expect(said).toHaveLength(2);
    type("address", "10.0.0.5");
    expect(field("warning")?.textContent).toContain("Anyone who reaches 10.0.0.5");
    await press("save");
    expect(saved()).toMatchObject({
      bindHost: "10.0.0.5",
      host: { kind: "agent", agentId: "a1" },
    });
  });
});

describe("the addresses of an agent machine (#6086)", () => {
  const agent = (over: object) =>
    seedAgentsRegion({
      remoteAgents: [{ id: "a1", name: "Build server", config: {}, ...over } as never],
    });
  const toAgent = async () => {
    await render();
    type("root", "/srv/docs");
    await act(async () => byTestId("pick-agent")!.click());
    await flushAsync();
  };

  it("a connected agent that lists them: chosen, and the preview uses its network address", async () => {
    agent({ connectionState: "connected", capabilities: { hostAddresses: true } });
    await toAgent();
    expect(listAgentAddresses).toHaveBeenCalledWith("a1");
    await press("bind-address");
    const address = field("address")!;
    expect(address.tagName).not.toBe("INPUT");
    expect(address.textContent).toContain("10.1.2.3 (eth0)");
    expect(field("address-note")).toBeNull();
    await press("bind-network");
    expect(field("address-preview")?.textContent).toContain("http://10.1.2.3:");
  });

  it("an agent that is not connected: typed, and the note says why", async () => {
    agent({ connectionState: "disconnected" });
    await toAgent();
    await press("bind-address");
    expect(field("address")?.tagName).toBe("INPUT");
    // An example, never a value that reads as typed (#8790).
    expect(field("address")?.getAttribute("placeholder")).toBe("e.g. 10.0.0.5");
    expect(field("address-note")?.textContent).toBe(
      "Build server is not connected, so termiHub cannot list its addresses. Type one, or connect it."
    );
    expect(listAgentAddresses).not.toHaveBeenCalled();
  });

  it("an agent too old to list them: typed, and the note says to update it", async () => {
    agent({ connectionState: "connected", capabilities: { hostAddresses: false } });
    await toAgent();
    await press("bind-address");
    expect(field("address")?.tagName).toBe("INPUT");
    expect(field("address-note")?.textContent).toContain("Update agent Build server");
    expect(listAgentAddresses).not.toHaveBeenCalled();
  });

  it("an agent that says it cannot: typed", async () => {
    vi.mocked(listAgentAddresses).mockResolvedValueOnce({ supported: false, addresses: [] });
    agent({ connectionState: "connected", capabilities: { hostAddresses: true } });
    await toAgent();
    await press("bind-address");
    expect(field("address")?.tagName).toBe("INPUT");
    expect(field("address-note")?.textContent).toContain("Update agent Build server");
  });
});

describe("the footer's still-needed line (#8418)", () => {
  it("links each field, and says Not saved after a refused Save", async () => {
    await render({ serverType: "http" });
    type("root", "");
    type("port", "");
    expect(note()).toBe("Still needed: the folder, the port");
    await press("save-start");
    expect(actions.saveEmbeddedServer).not.toHaveBeenCalled();
    expect(note()).toBe("Not saved. Still needed: the folder, the port");
    await act(async () => byTestId("server-editor-still-needed-port")!.click());
    expect(document.activeElement).toBe(field("port"));
    // Once it can save, the refused click is history.
    type("root", "/srv/docs");
    type("port", "8090");
    expect(note()).not.toContain("Not saved");
    expect(note()).not.toContain("Still needed");
  });
});

describe("the footer's status row (#9713)", () => {
  const noteEl = () => byTestId("server-editor-note");
  const actionsEl = () => byTestId("server-editor-actions");

  it("puts Still needed on its own row above the actions, with the info icon", async () => {
    await render({ serverType: "http" });
    type("root", "");
    expectOwnStatusRow(noteEl(), actionsEl());
    expectInfoIcon(noteEl());
    await press("save-start");
    expect(note()).toMatch(/^Not saved\. Still needed: the folder/);
    expectOwnStatusRow(noteEl(), actionsEl());
    expectInfoIcon(noteEl());
  });

  it("keeps a plain note on the same row, without an icon", async () => {
    await render({ serverType: "http" });
    type("root", "/srv/docs");
    await press("bind-network");
    expect(note()).toBe("Starts only when you start it.");
    expectOwnStatusRow(noteEl(), actionsEl());
    expectNoIcon(noteEl());
  });
});

describe("a folder shared from the file browser (slice 12)", () => {
  it("asks who and what, for this session only", async () => {
    await render({ serverType: "ftp", folder: "/home/ann/Builds" });
    expect((field("root") as HTMLInputElement).value).toBe("/home/ann/Builds");
    expect((field("name") as HTMLInputElement).value).toBe("");
    expect((field("name") as HTMLInputElement).placeholder).toBe("Builds");
    // Who can open it is asked, never preset: a share is for someone else (#6117).
    expect(checked("bind-here")).toBe("false");
    expect(checked("bind-network")).toBe("false");
    expect(note()).toBe("Still needed: who can open it");
    expect(byTestId("server-editor-title")?.textContent).toBe("Share Builds for now");
    expect(checked("can-download")).toBe("true");
    expect(field("temporary")?.getAttribute("aria-checked")).toBe("true");
    expect(field("autostart")).toBeNull();
    await press("bind-network");
    expect(field("warning")?.textContent).toContain("Anyone on your network can get these files.");
    await press("save-start");
    expect(saved()).toMatchObject({ temporary: true, autoStart: false, bindHost: "0.0.0.0" });
    expect(actions.startEmbeddedServer).toHaveBeenCalledWith(saved().id);
  });

  it("asks who also when the kind is changed (#6117)", async () => {
    await render({ serverType: "tftp", folder: "/srv/fw" });
    await act(async () => byTestId("server-editor-change-type")!.click());
    await press("proto-http");
    expect(checked("bind-here")).toBe("false");
    expect(note()).toBe("Still needed: who can open it");
  });

  it("can be kept", async () => {
    seed([{ ...DOCS, temporary: true }]);
    await render({ serverId: "srv-1" });
    await press("temporary");
    await press("autostart");
    await press("save");
    expect(saved().temporary).toBeUndefined();
    expect(saved().autoStart).toBe(true);
  });

  it("can be chosen for a new server, too", async () => {
    await render({ serverType: "http" });
    expect(field("temporary")?.getAttribute("aria-checked")).toBe("false");
  });

  it("is not offered for a saved server that is kept", async () => {
    seed([DOCS]);
    await render({ serverId: "srv-1" });
    expect(field("temporary")).toBeNull();
  });
});

describe("its port", () => {
  it("is one that no service of this computer is set to", async () => {
    seed([
      DOCS,
      { ...DOCS, id: "srv-2", port: 8081 },
      { ...DOCS, id: "far", port: 8082, host: { kind: "agent", agentId: "a1" } as never },
    ]);
    await render({ serverType: "http" });
    expect((field("port") as HTMLInputElement).value).toBe("8082");
    expect(byTestId("server-dialog-port-taken")).toBeNull();
    // The kind's preset moves with it.
    await act(async () => byTestId("server-editor-change-type")!.click());
    await press("proto-ftp");
    expect((field("port") as HTMLInputElement).value).toBe("2121");
  });

  it("that another service is set to is said, with a free one", async () => {
    seed([DOCS]);
    await render({ serverType: "http" });
    type("port", "8080");
    expect(byTestId("server-dialog-port-taken")?.textContent).toBe(
      "Port 8080 is used by “Docs”. Use 8081"
    );
    await press("use-port");
    expect((field("port") as HTMLInputElement).value).toBe("8081");
    expect(byTestId("server-dialog-port-taken")).toBeNull();
  });

  it("that is taken is a warning, and the footer says it too (#8418)", async () => {
    seed([DOCS]);
    await render({ serverType: "http" });
    type("port", "8080");
    const warning = byTestId("server-dialog-port-taken");
    expect(warning?.getAttribute("data-tone")).toBe("warning");
    expect(warning?.querySelector(".ui-meaning-tone--warning")).not.toBeNull();
    // Beside "Still needed: the folder", not instead of it.
    expect(note()).toBe("Still needed: the folder · Port 8080 is taken");
    type("root", "/srv/docs");
    expect(note()).toContain(" · Port 8080 is taken");
    expect(note()).not.toContain("Still needed");
  });

  it("on another machine is not this computer's", async () => {
    seed([DOCS]);
    await render({ serverType: "http" });
    type("port", "8080");
    expect(byTestId("server-dialog-port-taken")).not.toBeNull();
    await act(async () => byTestId("pick-agent")!.click());
    expect(byTestId("server-dialog-port-taken")).toBeNull();
  });

  it("of the server itself is not taken, nor one on another machine", async () => {
    seed([DOCS]);
    await render({ serverId: "srv-1" });
    expect(byTestId("server-dialog-port-taken")).toBeNull();
    await act(async () => byTestId("pick-agent")!.click());
    type("port", "8080");
    expect(byTestId("server-dialog-port-taken")).toBeNull();
  });

  it("of a TFTP server says that devices ask on 69", async () => {
    await render({ serverType: "tftp" });
    expect(byTestId("server-dialog-tftp-port")?.textContent).toBe(
      "Devices usually ask on port 69. Set the device to port 6969, or use 69 here."
    );
    type("port", "69");
    expect(byTestId("server-dialog-tftp-port")?.textContent).toContain(
      "Devices ask on this port by default."
    );
    await render({ serverType: "http" }, "tab-2");
    expect(byTestId("server-dialog-tftp-port")).toBeNull();
  });
});

describe("a port below 1024 (#10149)", () => {
  afterEach(() => {
    platform.current = "linux";
  });
  const privileged = () => byTestId("server-dialog-port-privileged");

  it("is a warning on Linux, and Save still saves it", async () => {
    await render({ serverType: "http" });
    expect(privileged()).toBeNull();
    type("port", "80");
    expect(privileged()?.getAttribute("data-tone")).toBe("warning");
    expect(privileged()?.textContent).toBe(
      "On Linux, only an administrator may open a port below 1024: start termiHub so, or allow it (CAP_NET_BIND_SERVICE)."
    );
    type("root", "/srv/docs");
    await press("save");
    expect(saved()).toMatchObject({ port: 80 });
  });

  it("warns a TFTP server on 69 too, once, beside what devices ask", async () => {
    await render({ serverType: "tftp" });
    type("port", "69");
    expect(privileged()).not.toBeNull();
    expect(byTestId("server-dialog-tftp-port")?.textContent).toBe(
      "Devices ask on this port by default."
    );
  });

  it("is not warned of on an agent, nor on macOS or Windows", async () => {
    await render({ serverType: "http" });
    type("port", "80");
    await act(async () => byTestId("pick-agent")!.click());
    expect(privileged()).toBeNull();
    for (const other of ["macos", "windows"] as const) {
      platform.current = other;
      await render({ serverType: "http" }, `tab-${other}`);
      type("port", "80");
      expect(privileged(), other).toBeNull();
    }
  });
});

describe("the sign-in", () => {
  it("asks for both, and saves them for the kind", async () => {
    await render({ serverType: "http" });
    type("root", "/srv/docs");
    await press("signin");
    expect(note()).toBe("Still needed: a user name, a password");
    type("username", "team");
    type("password", "secret");
    await press("save");
    expect(saved().httpAuth).toEqual({ username: "team", password: "secret" });
  });

  it("of a saved server keeps its password while the field is blank (#3514)", async () => {
    const asks = { ...DOCS, httpAuth: { username: "team", password: "" } };
    seed([asks]);
    await render({ serverId: "srv-1" });
    expect(checked("signin")).toBe("true");
    expect((field("password") as HTMLInputElement).placeholder).toBe("Saved, leave blank to keep");
    expect(note()).toBe("Starts only when you start it.");
    type("name", "Docs 2");
    await press("save");
    expect(saved().httpAuth).toEqual({ username: "team", password: "" });
  });

  it("of a saved server of another kind needs a new password", async () => {
    seed([{ ...DOCS, httpAuth: { username: "team", password: "" } }]);
    await render({ serverId: "srv-1" });
    await act(async () => byTestId("server-editor-change-type")!.click());
    await press("proto-ftp");
    expect((field("password") as HTMLInputElement).placeholder).toBe("");
    expect(note()).toBe("Still needed: a password");
  });
});

describe("a saved one", () => {
  it("is called by its name, and keeps what the editor does not know", async () => {
    seed([{ ...DOCS, bindHost: "10.1.2.3", maxTransferBytes: 5 }]);
    await render({ serverId: "srv-1" });
    expect(byTestId("server-editor-title")?.textContent).toBe("Docs");
    expect(field("address")?.getAttribute("data-value")).toBe("10.1.2.3");
    // Focus without selecting: typing must not replace the folder.
    const folder = field("root") as HTMLInputElement;
    expect(document.activeElement).toBe(folder);
    expect(folder.selectionEnd! - folder.selectionStart!).toBe(0);
    type("name", "Docs 2");
    expect(field("save")?.className).toContain("primary");
    await press("save");
    expect(saved()).toMatchObject({
      id: "srv-1",
      name: "Docs 2",
      bindHost: "10.1.2.3",
      maxTransferBytes: 5,
    });
    expect(saved()).not.toHaveProperty("host");
  });

  it("keeps who can open it when its kind changes (#6076)", async () => {
    seed([DOCS]);
    await render({ serverId: "srv-1" });
    await act(async () => byTestId("server-editor-change-type")!.click());
    await press("proto-tftp");
    expect(checked("bind-here")).toBe("true");
  });

  it("is not reset by its state or its traffic", async () => {
    seed([DOCS], "running");
    await render({ serverId: "srv-1" });
    type("name", "Mine");
    act(() => seed([{ ...DOCS }], "running"));
    await flushAsync();
    expect((field("name") as HTMLInputElement).value).toBe("Mine");
  });

  it("that runs says when changes apply, and can be restarted with them", async () => {
    seed([DOCS], "running");
    await render({ serverId: "srv-1" });
    // Said always while it runs (#6117); a restart only when saved
    // changes wait for one (#6774).
    const subtitle = () => byTestId("server-editor-subtitle")?.textContent;
    expect(subtitle()).toContain("· Running");
    expect(subtitle()).not.toContain("Restart");
    act(() =>
      useAppStore.setState((s) => ({
        embeddedServerStates: {
          "srv-1": { ...s.embeddedServerStates["srv-1"], restartPending: true },
        },
      }))
    );
    expect(subtitle()).toContain("Running. Restart to apply your changes.");
    // Activity is not where changes are made: the hint stays on Settings (#6259).
    act(() => useEditorViews.getState().show("srv-1", "activity"));
    expect(subtitle()).not.toContain("Running");
    act(() => useEditorViews.getState().show("srv-1", "settings"));
    type("port", "8090");
    expect(note()).toBe("Changes apply when it restarts.");
    expect(field("save")?.textContent).toBe("Save, apply later");
    // Closing without saving keeps it as it runs.
    await act(async () => byTestId("server-dialog-cancel")!.click());
    expect(byTestId("unsaved-changes-dialog")?.textContent).toContain(
      "It keeps running unchanged."
    );
    await act(async () => byTestId("unsaved-changes-cancel")!.click());
    expect(field("save-start")?.textContent).toBe("Save and restart");
    await press("save-start");
    expect(actions.restartEmbeddedServer).toHaveBeenCalledWith("srv-1");
    expect(actions.startEmbeddedServer).not.toHaveBeenCalled();
  });

  it("moves only when another machine is chosen, and says that it stops it", async () => {
    seed([DOCS], "running");
    await render({ serverId: "srv-1" });
    const hint = () => byTestId("server-dialog-runloc-field")?.textContent;
    expect(hint()).not.toContain("Saving stops it");
    await act(async () => byTestId("pick-agent")!.click());
    expect(hint()).toContain("It is running. Saving stops it");
    // It is stopped, not restarted.
    expect(note()).toBe("Starts only when you start it.");
    await press("save");
    expect(saved().host).toEqual({ kind: "agent", agentId: "a1" });
  });

  it("that does not run is moved without a word", async () => {
    seed([DOCS], "stopped");
    await render({ serverId: "srv-1" });
    await act(async () => byTestId("pick-agent")!.click());
    expect(byTestId("server-dialog-runloc-field")?.textContent).not.toContain("Saving stops it");
  });

  it("on an unreadable machine keeps it", async () => {
    seed([{ ...DOCS, host: { kind: "moon" } as never }]);
    await render({ serverId: "srv-1" });
    expect(field("runloc")?.getAttribute("data-value")).toBe("unreadable");
    type("name", "Docs 2");
    await press("save");
    expect(saved()).not.toHaveProperty("host");
  });

  it("that arrives later fills the form", async () => {
    await render({ serverId: "srv-1" });
    act(() => seed([DOCS]));
    await flushAsync();
    expect((field("root") as HTMLInputElement).value).toBe("/srv/docs");
    expect(useAppStore.getState().editorDirtyTabs[TAB]).toBe(false);
  });
});

it.each(["http", "ftp"] as const)(
  "a copy of one with a password asks for it (#6028, F-4): %s",
  async (serverType) => {
    const auth =
      serverType === "http"
        ? { httpAuth: { username: "web", password: "" } }
        : { ftpAuth: { type: "credentials" as const, username: "web", password: "" } };
    const host = { kind: "agent", agentId: "a1" } as never;
    seed([{ ...DOCS, serverType, ...auth, host, autoStart: true, maxTransferBytes: 5 }]);
    await render({ copyOf: "srv-1" });
    expect(field("copy-hint")?.textContent).toContain("password");
    expect(note()).toBe("Still needed: a password");
    type("password", "new-secret");
    await press("save");
    expect(saved()).toMatchObject({
      name: "Copy of Docs",
      host,
      autoStart: false,
      maxTransferBytes: 5,
    });
    expect(saved().id).not.toBe("srv-1");
    expect(JSON.stringify(saved())).toContain("new-secret");
  }
);

describe("Save and restart while it runs (#7873)", () => {
  /** A running server, `open` people connected to it, saved changes waiting or not. */
  const running = (open: number, restartPending = false) =>
    useAppStore.setState({
      embeddedServers: [DOCS],
      embeddedServerStates: {
        "srv-1": {
          serverId: "srv-1",
          status: "running",
          stats: {
            bytesSent: 0,
            bytesReceived: 0,
            activeConnections: open,
            totalConnections: open,
          },
          restartPending,
        },
      },
    });
  const dialog = () => byTestId("confirm-service-lifecycle-dialog");
  const disabled = (name: string) => field(name)?.getAttribute("aria-disabled");

  it("asks first when someone is connected, as the row's Restart does", async () => {
    running(2);
    await render({ serverId: "srv-1" });
    type("port", "8090");
    await press("save-start");
    expect(dialog()?.textContent).toContain("Restart “Docs”?");
    expect(actions.saveEmbeddedServer).not.toHaveBeenCalled();
    expect(actions.restartEmbeddedServer).not.toHaveBeenCalled();
    await act(async () => byTestId("confirm-service-lifecycle-confirm")!.click());
    await flushAsync();
    expect(saved().port).toBe(8090);
    expect(actions.restartEmbeddedServer).toHaveBeenCalledWith("srv-1");
    expect(actions.closeTab).toHaveBeenCalled();
  });

  it("keeps the editor and the service as they are when the ask is cancelled", async () => {
    running(1);
    await render({ serverId: "srv-1" });
    type("port", "8090");
    await press("save-start");
    await act(async () => byTestId("confirm-service-lifecycle-cancel")!.click());
    await flushAsync();
    expect(dialog()).toBeNull();
    expect(actions.saveEmbeddedServer).not.toHaveBeenCalled();
    expect(actions.restartEmbeddedServer).not.toHaveBeenCalled();
    expect(actions.closeTab).not.toHaveBeenCalled();
  });

  it("restarts at once when nobody is connected", async () => {
    running(0);
    await render({ serverId: "srv-1" });
    type("port", "8090");
    await press("save-start");
    expect(dialog()).toBeNull();
    expect(actions.restartEmbeddedServer).toHaveBeenCalledWith("srv-1");
  });

  it("does nothing to it while nothing changed, and says so", async () => {
    running(2);
    await render({ serverId: "srv-1" });
    expect(note()).toBe("No changes yet.");
    expect(disabled("save")).toBe("true");
    expect(disabled("save-start")).toBe("true");
    await press("save-start");
    await press("save");
    expect(dialog()).toBeNull();
    expect(actions.saveEmbeddedServer).not.toHaveBeenCalled();
    expect(actions.restartEmbeddedServer).not.toHaveBeenCalled();
    expect(actions.closeTab).not.toHaveBeenCalled();
  });

  it("with saved changes waiting, only restarts, after the same ask", async () => {
    running(1, true);
    await render({ serverId: "srv-1" });
    expect(note()).toBe("Changes apply when it restarts.");
    expect(disabled("save")).toBe("true");
    expect(field("save-start")?.textContent).toBe("Restart");
    await press("save-start");
    expect(dialog()?.textContent).toContain("Restart “Docs”?");
    await act(async () => byTestId("confirm-service-lifecycle-confirm")!.click());
    await flushAsync();
    expect(actions.saveEmbeddedServer).not.toHaveBeenCalled();
    expect(actions.restartEmbeddedServer).toHaveBeenCalledWith("srv-1");
  });

  it("says that changes apply when it restarts, and the start mode once stopped", async () => {
    running(0);
    await render({ serverId: "srv-1" });
    type("name", "Docs 2");
    expect(note()).toBe("Changes apply when it restarts.");
    expect(disabled("save")).toBe("false");
    act(() => seed([DOCS], "stopped"));
    await flushAsync();
    expect(note()).toBe("Starts only when you start it.");
  });
});

describe("unsaved changes (F-11)", () => {
  const dirty = () => useAppStore.getState().editorDirtyTabs[TAB];

  it("mark the tab until they are taken back", async () => {
    await render();
    expect(dirty()).toBeFalsy();
    type("name", "x");
    expect(dirty()).toBe(true);
    type("name", "");
    expect(dirty()).toBe(false);
  });

  it.each([
    ["Cancel", () => press("cancel")],
    ["Escape", async () => pressEscape("server-dialog-name")],
  ])("are asked about on %s", async (_name, dismiss) => {
    await render();
    type("root", "/srv/docs");
    type("name", "Docs");
    await dismiss();
    await flushAsync();
    expect(actions.closeTab).not.toHaveBeenCalled();
    expect(unsavedPromptOpen()).toBe(true);
    await act(async () => byTestId("unsaved-changes-save-and-close")!.click());
    await flushAsync();
    expect(saved().name).toBe("Docs");
    expect(actions.closeTab).toHaveBeenCalledWith(TAB, PANEL);
  });

  it("can be dropped", async () => {
    await render();
    type("name", "Docs");
    await press("cancel");
    await act(async () => byTestId("unsaved-changes-just-close")!.click());
    expect(actions.saveEmbeddedServer).not.toHaveBeenCalled();
    expect(actions.closeTab).toHaveBeenCalledWith(TAB, PANEL);
  });

  it("without any it closes at once", async () => {
    await render();
    await press("cancel");
    expect(actions.closeTab).toHaveBeenCalledWith(TAB, PANEL);
  });
});

describe("a tab that moves to another window (#4500)", () => {
  const tab = (meta: ServerEditorMeta): TerminalTab => ({
    id: "tab-src",
    sessionId: null,
    title: "New file server",
    connectionType: "local",
    contentType: "server-editor",
    config: { type: "local", config: {} },
    panelId: "panel-src",
    isActive: true,
    serverEditorMeta: meta,
  });

  it.each([null, "srv-1"])("takes its draft along, but no password (%s)", async (serverId) => {
    if (serverId) seed([DOCS]);
    seedSingleTab(tab({ serverId }));
    await render({ serverId }, "tab-src");
    type("name", "Mine");
    await press("signin");
    type("username", "team");
    type("password", "secret");
    const record = await moveTabs();
    expect(record.tab.editorDirty).toBe(true);
    expect(record.tab.formDraft?.kind).toBe("server-editor");
    expect(JSON.stringify(record)).not.toContain("secret");
    expect(record.tab.serverEditorMeta).toEqual({ serverId });

    act(() => root.unmount());
    root = createRoot(container);
    const moved = hydrateInDestination(record, "panel-dst");
    expect(useAppStore.getState().tabContent[moved].serverEditorMeta).toEqual({ serverId });
    await render({ serverId }, moved);
    expect((field("name") as HTMLInputElement).value).toBe("Mine");
    expect((field("username") as HTMLInputElement).value).toBe("team");
    expect((field("password") as HTMLInputElement).value).toBe("");
    expect(useAppStore.getState().editorDirtyTabs[moved]).toBe(true);
    expect(actions.saveEmbeddedServer).not.toHaveBeenCalled();
  });
});

it("keeps its unsaved values across a re-mount in the same window (#9227)", async () => {
  seed([DOCS]);
  seedSingleTab({
    id: "tab-src",
    sessionId: null,
    title: "Edit: Docs",
    connectionType: "local",
    contentType: "server-editor",
    config: { type: "local", config: {} },
    panelId: "panel-src",
    isActive: true,
    serverEditorMeta: { serverId: "srv-1" },
  } as TerminalTab);
  await render({ serverId: "srv-1" }, "tab-src");
  type("name", "Mine");
  expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);

  await render({ serverId: "srv-1" }, "tab-src", "panel-2");

  expect((field("name") as HTMLInputElement).value).toBe("Mine");
  expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);
  expect(actions.saveEmbeddedServer).not.toHaveBeenCalled();
});

describe("maximize and a typed password (#9250)", () => {
  const tab = {
    id: "tab-src",
    sessionId: null,
    title: "Edit: Docs",
    connectionType: "local",
    contentType: "server-editor",
    config: { type: "local", config: {} },
    panelId: "panel-src",
    isActive: true,
    serverEditorMeta: { serverId: "srv-1" },
  } as TerminalTab;

  /** The in-panel editor, plus the zoom overlay's editor while `zoomed`. */
  async function renderZoom(zoomed: boolean) {
    const editor = (
      <FileServerEditor
        key="tab-src"
        tabId="tab-src"
        meta={{ serverId: "srv-1" }}
        isVisible={true}
      />
    );
    await act(async () =>
      root.render(
        withTooltip(
          <>
            <div key="panel-1" data-testid="in-panel">
              {editor}
            </div>
            {zoomed && (
              <div key="zoom" data-testid="zoom-overlay">
                {editor}
              </div>
            )}
          </>
        )
      )
    );
    await flushAsync();
  }

  const fieldIn = (scope: string, name: string) =>
    container.querySelector<HTMLInputElement>(
      `[data-testid="${scope}"] [data-testid="server-dialog-${name}"]`
    )!;

  it("keeps the edits made while maximized after Restore", async () => {
    seed([DOCS]);
    seedSingleTab(tab);
    await renderZoom(false);
    await renderZoom(true);
    typeIntoElement(fieldIn("zoom-overlay", "name"), "Mine");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);

    await renderZoom(false);

    expect(fieldIn("in-panel", "name").value).toBe("Mine");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);
    typeIntoElement(fieldIn("in-panel", "name"), "Docs");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(false);
    expect(actions.saveEmbeddedServer).not.toHaveBeenCalled();
  });

  it("keeps a typed password when the tab is split or moved in the window", async () => {
    seed([DOCS]);
    seedSingleTab(tab);
    await render({ serverId: "srv-1" }, "tab-src");
    await press("signin");
    type("username", "team");
    type("password", "pa55-secret");

    await render({ serverId: "srv-1" }, "tab-src", "panel-2");

    expect((field("username") as HTMLInputElement).value).toBe("team");
    expect((field("password") as HTMLInputElement).value).toBe("pa55-secret");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);
    expectSecretStaysInMemory("pa55-secret");

    // A move to another window still leaves it behind.
    const record = await moveTabs();
    expect(JSON.stringify(record)).not.toContain("pa55-secret");
    expectSecretStaysInMemory("pa55-secret");
  });
});

it("a tab without changes moves without a draft", async () => {
  seed([DOCS]);
  seedSingleTab({ id: "tab-src", contentType: "server-editor" } as TerminalTab);
  await render({ serverId: "srv-1" }, "tab-src");
  expect(readFormDraft("tab-src")).toBeNull();
  type("name", "Mine");
  expect(readFormDraft("tab-src")).not.toBeNull();
});

it("a moved draft is kept when its server arrives later", async () => {
  const tab = {
    id: "tab-src",
    sessionId: null,
    title: "Edit: Docs",
    connectionType: "local",
    contentType: "server-editor",
    config: { type: "local", config: {} },
    panelId: "panel-src",
    isActive: true,
    serverEditorMeta: { serverId: "srv-1" },
  } as TerminalTab;
  seed([DOCS]);
  seedSingleTab(tab);
  await render({ serverId: "srv-1" }, "tab-src");
  type("name", "Mine");
  const record = await moveTabs();
  act(() => root.unmount());
  root = createRoot(container);
  act(() => seed([]));
  const moved = hydrateInDestination(record, "panel-dst");
  await render({ serverId: "srv-1" }, moved);
  act(() => seed([DOCS]));
  await flushAsync();
  expect((field("name") as HTMLInputElement).value).toBe("Mine");
  expect(useAppStore.getState().editorDirtyTabs[moved]).toBe(true);
});

it("has no accessibility violations, also with a warning and an error", async () => {
  await render({ serverType: "ftp" });
  await press("bind-network");
  await press("signin");
  await press("save-start");
  await act(async () => byTestId("server-editor-change-type")!.click());
  expect(await checkA11y()).toHaveNoViolations();
});

describe("the start mode beside Save (#6221)", () => {
  it("of a saved one that starts only by hand", async () => {
    seed([DOCS]);
    await render({ serverId: "srv-1" });
    expect(note()).toBe("Starts only when you start it.");
  });

  it("of a saved one that starts with termiHub", async () => {
    seed([{ ...DOCS, autoStart: true }]);
    await render({ serverId: "srv-1" });
    expect(note()).toBe("Starts when termiHub starts.");
  });

  it("follows the option, and a temporary one never starts by itself", async () => {
    seed([DOCS]);
    await render({ serverId: "srv-1" });
    await press("autostart");
    expect(note()).toBe("Starts when termiHub starts.");
    await press("autostart");
    expect(note()).toBe("Starts only when you start it.");
    seed([{ ...DOCS, id: "srv-2", temporary: true, autoStart: true }]);
    await render({ serverId: "srv-2" }, "tab-2");
    expect(note()).toBe("Starts only when you start it.");
  });
});

describe("its start options (#8790)", () => {
  it("stand in one labelled Start group, the tunnel editor's", async () => {
    await render({ serverType: "http" });
    const group = field("start")!;
    expect(group).not.toBeNull();
    expect(group.getAttribute("role")).toBe("group");
    const label = document.getElementById(group.getAttribute("aria-labelledby")!);
    expect(label?.textContent).toBe("Start");
    expect(group.contains(field("temporary"))).toBe(true);
    expect(group.contains(field("autostart"))).toBe(true);
  });

  it("say that a folder shared for now is removed, not only stopped (#8791)", async () => {
    await render({ serverType: "ftp", folder: "/home/ann/Builds" });
    expect(field("temporary")?.getAttribute("aria-label")).toBe("Remove when termiHub closes");
    expect(field("start")?.textContent).toContain("Remove when termiHub closes");
  });
});

/**
 * Dirty and unsaveable (#8893): the prompt used to hide Save and close with no
 * reason. It now says what is still needed, as the connection editor's does
 * (#8886), and Save and close leaves the prompt for the first blocking field.
 */
describe("the unsaved-changes prompt when it cannot save", () => {
  /** Frame callbacks, run by {@link settle} once the prompt has closed. */
  let frames: FrameRequestCallback[] = [];

  /** Let the prompt unmount, then run the next frame, where focus moves. */
  async function settle() {
    await flushAsync();
    act(() => {
      const queued = frames;
      frames = [];
      queued.forEach((cb) => cb(0));
    });
    await flushAsync();
  }

  beforeEach(() => {
    frames = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
  });

  afterEach(() => {
    vi.mocked(window.requestAnimationFrame).mockRestore();
  });

  /** Clear the port (dirty and unsaveable), then ask to close. */
  async function askWithoutPort() {
    await render({ serverType: "http" });
    type("root", "/srv/docs");
    type("port", "");
    await press("cancel");
    expect(unsavedPromptOpen()).toBe(true);
  }

  it("names what is still needed and marks Save and close unavailable", async () => {
    await askWithoutPort();
    const blocked = byTestId("unsaved-changes-save-blocked");
    expect(blocked?.textContent).toBe("Still needed: the port");
    expect(byTestId("unsaved-changes-still-needed-port")).not.toBeNull();
    const saveAndClose = byTestId("unsaved-changes-save-and-close")!;
    expect(saveAndClose.getAttribute("aria-disabled")).toBe("true");
    expect(saveAndClose.getAttribute("aria-describedby")).toBe(blocked?.id);
  });

  it("Save and close leaves the prompt, focuses the field and keeps the tab", async () => {
    await askWithoutPort();
    await act(async () => byTestId("unsaved-changes-save-and-close")!.click());
    await settle();
    expect(unsavedPromptOpen()).toBe(false);
    expect(useAppStore.getState().pendingCloseRequest).toBeNull();
    expect(actions.closeTab).not.toHaveBeenCalled();
    expect(actions.saveEmbeddedServer).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field("port"));
    expect(note()).toBe("Not saved. Still needed: the port");
  });

  it("a Still needed link in the prompt leaves it and goes to that field", async () => {
    await askWithoutPort();
    await act(async () => byTestId("unsaved-changes-still-needed-port")!.click());
    await settle();
    expect(unsavedPromptOpen()).toBe(false);
    expect(actions.closeTab).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field("port"));
  });

  it("a saveable dirty form shows no blocker", async () => {
    await render();
    type("root", "/srv/docs");
    type("name", "Docs");
    await press("cancel");
    expect(byTestId("unsaved-changes-save-blocked")).toBeNull();
    expect(byTestId("unsaved-changes-save-and-close")!.hasAttribute("aria-disabled")).toBe(false);
  });
});

describe("opened at who can open it (#10161)", () => {
  const scrolled = vi.fn();
  const inGroup = () => field("bind-host")!.contains(document.activeElement);
  beforeEach(() => {
    Element.prototype.scrollIntoView = scrolled;
    useEditorViews.setState({ views: {}, focus: {} });
  });
  afterEach(() => useEditorViews.setState({ views: {}, focus: {} }));

  it("lands on the chosen option of the group, not on the folder", async () => {
    seed([DOCS]);
    act(() => useEditorViews.getState().show("srv-1", "settings", "who"));
    await render({ serverId: "srv-1" });
    expect(inGroup()).toBe(true);
    expect(document.activeElement).toBe(field("bind-here"));
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
    expect(scrolled).toHaveBeenCalledWith({ block: "center" });
    expect(useEditorViews.getState().focus).toEqual({});
  });

  it("goes there from its Activity; opened plainly it starts at the folder", async () => {
    seed([DOCS]);
    act(() => useEditorViews.getState().show("srv-1", "activity"));
    await render({ serverId: "srv-1" });
    act(() => useEditorViews.getState().show("srv-1", "settings", "who"));
    await flushAsync();
    expect(inGroup()).toBe(true);
    act(() => root.unmount());
    root = createRoot(container);
    await render({ serverId: "srv-1" });
    expect(document.activeElement).toBe(field("root"));
  });
});
