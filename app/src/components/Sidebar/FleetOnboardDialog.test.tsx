/**
 * Tests for the fleet-onboard dialog (#1961): it stamps N saved connections
 * from a chosen template connection and persists them via the store's bulk-add.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import React, { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { FleetOnboardDialog } from "./FleetOnboardDialog";
import { TooltipProvider, toast } from "@/components/ui";
import type { ConnectionTypeInfo, InventoryHost, SavedConnection } from "@/types/connection";

vi.mock("@/services/api", () => ({}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

/** Dialog status lines registered right now (#5830), to tell inline from toast. */
const liveInlineSinks = { count: 0 };
vi.mock("@/components/ui/Toast/toast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/Toast/toast")>();
  return {
    ...actual,
    registerInlineStatusSink: (sink: Parameters<typeof actual.registerInlineStatusSink>[0]) => {
      liveInlineSinks.count += 1;
      const unregister = actual.registerInlineStatusSink(sink);
      return () => {
        liveInlineSinks.count -= 1;
        unregister();
      };
    },
  };
});

function sshConnection(id: string, settings: Record<string, unknown> = {}): SavedConnection {
  return {
    id,
    name: id,
    folderId: null,
    config: { type: "ssh", config: { host: "template.host", username: "deploy", ...settings } },
  };
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

/** A registry entry whose schema exposes the given field keys. */
function typeInfo(typeId: string, fieldKeys: string[]): ConnectionTypeInfo {
  return {
    typeId,
    displayName: typeId,
    icon: typeId,
    schema: {
      groups: [
        {
          key: "main",
          label: "Main",
          fields: fieldKeys.map((key) => ({
            key,
            label: key,
            fieldType: { type: "text" },
            required: false,
          })),
        },
      ],
    },
    capabilities: {} as ConnectionTypeInfo["capabilities"],
  } as ConnectionTypeInfo;
}

function openSelect(testId: string) {
  const trigger = q(testId) as HTMLButtonElement;
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

function optionLabels(): string[] {
  return Array.from(document.querySelectorAll('[role="option"]')).map((o) => o.textContent ?? "");
}

function pickTemplate(label: string) {
  openSelect("fleet-onboard-template");
  const option = Array.from(document.querySelectorAll('[role="option"]')).find((o) =>
    o.textContent?.includes(label)
  ) as HTMLElement | undefined;
  expect(option).toBeTruthy();
  act(() => {
    option?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

const isDisabled = (testId: string) => (q(testId) as HTMLButtonElement).disabled;

setupConnectionsRegion();

describe("FleetOnboardDialog", () => {
  let container: HTMLDivElement;
  let root: Root;
  let bulkAddConnections: Mock<(connections: SavedConnection[]) => void>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    bulkAddConnections = vi.fn<(connections: SavedConnection[]) => void>();
    useAppStore.setState({ bulkAddConnections });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderWith(connections: SavedConnection[], rows: InventoryHost[]) {
    seedConnectionsRegion({ connections, folders: [] });
    await act(async () =>
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(FleetOnboardDialog, {
            open: true,
            onOpenChange: () => {},
            rows,
            sourceLabel: "a CSV inventory",
          }),
        })
      )
    );
    await flushAsync();
  }

  it("builds one connection per row from the picked template and bulk-adds them", async () => {
    await renderWith(
      [sshConnection("prod-template")],
      [
        { host: "web1.internal", label: "Web 1" },
        { host: "web2.internal", label: "Web 2" },
      ]
    );

    expect(q("fleet-onboard-dialog")).not.toBeNull();
    pickTemplate("prod-template");
    act(() => q("fleet-onboard-import").click());

    expect(bulkAddConnections).toHaveBeenCalledTimes(1);
    const built = bulkAddConnections.mock.calls[0][0];
    expect(built).toHaveLength(2);
    expect(built[0].config.config.host).toBe("web1.internal");
    expect(built[0].config.config.username).toBe("deploy");
    expect(built[0].name).toBe("Web 1");
    expect(built[1].config.config.host).toBe("web2.internal");
  });

  it("shows an empty state and does not bulk-add when no template connection exists", async () => {
    await renderWith([], [{ host: "web1.internal", label: "Web 1" }]);

    expect(q("fleet-onboard-no-templates")).not.toBeNull();
    // The import button is disabled with no template.
    act(() => q("fleet-onboard-import").click());
    expect(bulkAddConnections).not.toHaveBeenCalled();
  });

  it("skips hosts already present in the target folder", async () => {
    await renderWith(
      [
        sshConnection("prod-template"),
        {
          ...sshConnection("existing"),
          config: { type: "ssh", config: { host: "web1.internal" } },
        },
      ],
      [
        { host: "web1.internal", label: "Web 1" },
        { host: "web2.internal", label: "Web 2" },
      ]
    );

    pickTemplate("prod-template");
    act(() => q("fleet-onboard-import").click());
    const built = bulkAddConnections.mock.calls[0][0];
    // web1 already exists at root → only web2 is added.
    expect(built).toHaveLength(1);
    expect(built[0].config.config.host).toBe("web2.internal");
  });

  it("does not pre-select a template: Add stays disabled until the user picks one", async () => {
    await renderWith(
      [sshConnection("alpha"), sshConnection("beta")],
      [{ host: "web1.internal", label: "Web 1" }]
    );

    expect(isDisabled("fleet-onboard-import")).toBe(true);
    act(() => q("fleet-onboard-import").click());
    expect(bulkAddConnections).not.toHaveBeenCalled();

    pickTemplate("beta");
    expect(isDisabled("fleet-onboard-import")).toBe(false);
    act(() => q("fleet-onboard-import").click());
    expect(bulkAddConnections).toHaveBeenCalledTimes(1);
  });

  it("offers only host-based connection types as templates", async () => {
    useAppStore.setState({
      connectionTypes: [
        typeInfo("ssh", ["host", "port", "username"]),
        typeInfo("telnet", ["host", "port"]),
        typeInfo("serial", ["port", "baudRate"]),
        typeInfo("local", ["shell"]),
      ],
    });
    await renderWith(
      [
        sshConnection("ssh-box"),
        { id: "tel", name: "tel-box", folderId: null, config: { type: "telnet", config: {} } },
        {
          id: "ser",
          name: "serial-box",
          folderId: null,
          config: { type: "serial", config: { port: "/dev/ttyUSB0" } },
        },
        { id: "loc", name: "local-box", folderId: null, config: { type: "local", config: {} } },
      ],
      [{ host: "web1.internal", label: "Web 1" }]
    );

    openSelect("fleet-onboard-template");
    const labels = optionLabels();
    expect(labels.some((l) => l.includes("ssh-box"))).toBe(true);
    expect(labels.some((l) => l.includes("tel-box"))).toBe(true);
    expect(labels.some((l) => l.includes("serial-box"))).toBe(false);
    expect(labels.some((l) => l.includes("local-box"))).toBe(false);
  });

  it("names each template's type as the palette does, never the raw id (#9945)", async () => {
    useAppStore.setState({
      connectionTypes: [
        { ...typeInfo("ssh", ["host", "port", "username"]), displayName: "SSH" },
        { ...typeInfo("acme:modbus", ["host", "port"]), displayName: "Modbus TCP" },
      ],
    });
    await renderWith(
      [
        sshConnection("ssh-box"),
        { id: "mb", name: "plc-box", folderId: null, config: { type: "acme:modbus", config: {} } },
      ],
      [{ host: "web1.internal", label: "Web 1" }]
    );

    openSelect("fleet-onboard-template");
    const labels = optionLabels();
    expect(labels).toContain("ssh-box (SSH)");
    expect(labels).toContain("plc-box (Modbus TCP)");
  });

  it("shows the empty state when no host-based template exists", async () => {
    useAppStore.setState({ connectionTypes: [typeInfo("local", ["shell"])] });
    await renderWith(
      [{ id: "loc", name: "local-box", folderId: null, config: { type: "local", config: {} } }],
      [{ host: "web1.internal", label: "Web 1" }]
    );
    expect(q("fleet-onboard-no-templates")).not.toBeNull();
  });

  it("keeps the picked template when the connections projection changes while open", async () => {
    const alpha = sshConnection("alpha", { username: "alpha-user" });
    const beta = sshConnection("beta", { username: "beta-user" });
    await renderWith([alpha, beta], [{ host: "web1.internal", label: "Web 1" }]);

    pickTemplate("beta");
    expect(isDisabled("fleet-onboard-import")).toBe(false);

    // The projection re-emits (e.g. another window added a connection).
    act(() => {
      seedConnectionsRegion({ connections: [alpha, beta, sshConnection("gamma")], folders: [] });
    });

    expect(isDisabled("fleet-onboard-import")).toBe(false);
    act(() => q("fleet-onboard-import").click());
    const built = bulkAddConnections.mock.calls[0][0];
    expect(built).toHaveLength(1);
    expect(built[0].config.config.username).toBe("beta-user");
  });

  describe("import outcome message (#6708)", () => {
    /** The dialog under a parent that really closes it, as the settings page does. */
    function Host({ rows }: { rows: InventoryHost[] }) {
      const [open, setOpen] = useState(true);
      return React.createElement(TooltipProvider, {
        delayDuration: 0,
        children: React.createElement(FleetOnboardDialog, {
          open,
          onOpenChange: setOpen,
          rows,
          sourceLabel: "a CSV inventory",
        }),
      });
    }

    /** `toast.info` calls, each with whether a dialog status line was live then. */
    function spyInfo() {
      const calls: { message: string; inline: boolean }[] = [];
      const spy = vi.spyOn(toast, "info").mockImplementation((message) => {
        calls.push({ message: String(message), inline: liveInlineSinks.count > 0 });
        return "id";
      });
      return { calls, spy };
    }

    async function renderHost(connections: SavedConnection[], rows: InventoryHost[]) {
      seedConnectionsRegion({ connections, folders: [] });
      await act(async () => root.render(React.createElement(Host, { rows })));
      await flushAsync();
    }

    const existing = (host: string, id = `existing-${host}`): SavedConnection => ({
      ...sshConnection(id),
      config: { type: "ssh", config: { host } },
    });

    afterEach(() => vi.restoreAllMocks());

    it("shows the skipped-hosts message as a toast after the dialog closes", async () => {
      const { calls } = spyInfo();
      await renderHost(
        [sshConnection("prod-template"), existing("web1.internal")],
        [
          { host: "web1.internal", label: "Web 1" },
          { host: "web2.internal", label: "Web 2" },
        ]
      );
      expect(liveInlineSinks.count).toBeGreaterThan(0);

      pickTemplate("prod-template");
      await act(async () => q("fleet-onboard-import").click());
      await flushAsync();

      expect(bulkAddConnections).toHaveBeenCalledTimes(1);
      expect(calls).toEqual([
        { message: "Skipped 1 host already present in this folder.", inline: false },
      ]);
    });

    it("shows the all-exist message as a toast after the dialog closes", async () => {
      const { calls } = spyInfo();
      await renderHost(
        [sshConnection("prod-template"), existing("web1.internal"), existing("web2.internal")],
        [
          { host: "web1.internal", label: "Web 1" },
          { host: "web2.internal", label: "Web 2" },
        ]
      );

      pickTemplate("prod-template");
      await act(async () => q("fleet-onboard-import").click());
      await flushAsync();

      expect(bulkAddConnections).not.toHaveBeenCalled();
      expect(calls).toEqual([
        { message: "All 2 hosts already exist here — nothing to add.", inline: false },
      ]);
    });

    it("raises no message when every host is added", async () => {
      const { calls } = spyInfo();
      await renderHost(
        [sshConnection("prod-template")],
        [{ host: "web1.internal", label: "Web 1" }]
      );

      pickTemplate("prod-template");
      await act(async () => q("fleet-onboard-import").click());
      await flushAsync();

      expect(bulkAddConnections).toHaveBeenCalledTimes(1);
      expect(calls).toEqual([]);
    });

    it("raises the message once, even when the dialog unmounts after closing", async () => {
      const { calls } = spyInfo();
      await renderHost(
        [sshConnection("prod-template"), existing("web1.internal")],
        [{ host: "web1.internal", label: "Web 1" }]
      );

      pickTemplate("prod-template");
      await act(async () => q("fleet-onboard-import").click());
      await flushAsync();
      act(() => root.unmount());
      root = createRoot(container);

      expect(calls).toHaveLength(1);
    });
  });
});
