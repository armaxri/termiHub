/**
 * Distinct connection-type icons (#5622): every built-in connection type gets
 * its own glyph, the SSH glyph is never a Wi-Fi/connectivity glyph, and the
 * graphical types (VNC/RDP) never borrow the local-shell `>_` glyph. The icon
 * id is exposed as a `data-icon` attribute so product-run grades can check it.
 */
import type React from "react";
import { describe, it, expect, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";

/** Render into a detached container and return it (React 19 createRoot). */
function render(ui: React.ReactElement): { container: HTMLElement } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(ui));
  return { container };
}
import type { ConnectionConfig } from "@/types/terminal";
import {
  ConnectionIcon,
  ConnectionTypeIcon,
  getConnectionTypeIconInfo,
  getDefaultIconInfo,
} from "./connectionIcons";

const BUILTIN_TYPES = ["local", "ssh", "serial", "telnet", "docker", "vnc", "rdp", "wsl"];

function iconIdOf(container: HTMLElement): string | null {
  return container.querySelector("svg")?.getAttribute("data-icon") ?? null;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("connection type icons (#5622)", () => {
  it("gives every built-in connection type a distinct icon id", () => {
    const ids = BUILTIN_TYPES.map((t) => getConnectionTypeIconInfo(t).id);
    expect(new Set(ids).size).toBe(BUILTIN_TYPES.length);
  });

  it("uses a dedicated SSH glyph, never a Wi-Fi/connectivity glyph", () => {
    const { id } = getConnectionTypeIconInfo("ssh");
    expect(id).toBe("square-terminal");
    expect(id).not.toMatch(/wifi/);
  });

  it("uses remote-desktop glyphs for VNC and RDP, never the local-shell glyph", () => {
    const local = getConnectionTypeIconInfo("local").id;
    expect(getConnectionTypeIconInfo("vnc").id).toBe("screen-share");
    expect(getConnectionTypeIconInfo("rdp").id).toBe("laptop");
    expect(getConnectionTypeIconInfo("vnc").id).not.toBe(local);
    expect(getConnectionTypeIconInfo("rdp").id).not.toBe(local);
  });

  it("falls back to the terminal glyph for an unknown (plugin) type", () => {
    expect(getConnectionTypeIconInfo("my-plugin-type").id).toBe("terminal");
  });

  it.each([
    ["local", { type: "local", config: {} }, "terminal"],
    ["ssh", { type: "ssh", config: { host: "h", username: "u" } }, "square-terminal"],
    ["vnc", { type: "vnc", config: { host: "h" } }, "screen-share"],
    ["rdp", { type: "rdp", config: { host: "h" } }, "laptop"],
    ["serial", { type: "serial", config: {} }, "cable"],
    ["telnet", { type: "telnet", config: {} }, "router"],
    ["docker", { type: "docker", config: {} }, "container"],
  ])("ConnectionIcon renders data-icon for %s", (_type, config, expected) => {
    const { container } = render(<ConnectionIcon config={config as ConnectionConfig} />);
    expect(iconIdOf(container)).toBe(expected);
    expect(getDefaultIconInfo(config as ConnectionConfig).id).toBe(expected);
  });

  it("ConnectionIcon renders three different icons for ssh, vnc and local", () => {
    const ids = (["ssh", "vnc", "local"] as const).map((type) => {
      const { container } = render(
        <ConnectionIcon config={{ type, config: {} } as ConnectionConfig} />
      );
      return iconIdOf(container);
    });
    expect(new Set(ids).size).toBe(3);
  });

  it("ConnectionIcon tags a custom icon with its stored name", () => {
    const { container } = render(
      <ConnectionIcon
        config={{ type: "ssh", config: {} } as ConnectionConfig}
        customIcon="Rocket"
      />
    );
    expect(iconIdOf(container)).toBe("Rocket");
  });

  it("ConnectionIcon tags the WSL penguin glyph", () => {
    const { container } = render(
      <ConnectionIcon config={{ type: "wsl", config: {} } as ConnectionConfig} />
    );
    expect(iconIdOf(container)).toBe("penguin");
  });

  it.each(BUILTIN_TYPES)("ConnectionTypeIcon matches the type map for %s", (type) => {
    const { container } = render(<ConnectionTypeIcon type={type} />);
    expect(iconIdOf(container)).toBe(getConnectionTypeIconInfo(type).id);
  });
});

/**
 * #5850: the key glyph means saved credentials (the status bar's Keychain
 * indicator, the credential chooser), the globe means the web, and VNC/RDP
 * share the monitor family with distinct marks.
 */
describe("connection type icons don't borrow other meanings (#5850)", () => {
  const ALL_TYPES = [...BUILTIN_TYPES, "remote"];

  it("no connection type uses the credential key glyph", () => {
    for (const type of ALL_TYPES) {
      expect(getConnectionTypeIconInfo(type).id, type).not.toMatch(/key/);
    }
  });

  it("the Keychain indicator's key glyph matches no connection type glyph", async () => {
    const { useAppStore } = await import("@/store/appStore");
    const { CredentialStoreIndicator } =
      await import("@/components/CredentialStoreIndicator/CredentialStoreIndicator");
    useAppStore.setState({
      credentialStoreStatus: { mode: "os_keychain", status: "unlocked" },
    } as never);
    const { container } = render(withTooltip(<CredentialStoreIndicator />));
    const keychain = iconIdOf(container);
    expect(keychain).toBe("key-round");
    const typeIds = ALL_TYPES.map((t) => getConnectionTypeIconInfo(t).id);
    expect(typeIds).not.toContain(keychain);
  });

  it("telnet is a network-device glyph, not the web globe", () => {
    expect(getConnectionTypeIconInfo("telnet").id).toBe("router");
  });

  it("SSH is not the local-shell glyph", () => {
    expect(getConnectionTypeIconInfo("ssh").id).not.toBe(getConnectionTypeIconInfo("local").id);
  });
});

/**
 * #6697: VNC and RDP were two monitors that could not be told apart at 16px,
 * and Telnet drew the Connections activity-bar glyph.
 */
describe("connection type icons read apart at a glance (#6697)", () => {
  it("VNC and RDP have different silhouettes, not two marks on one monitor", () => {
    const vnc = getConnectionTypeIconInfo("vnc").id;
    const rdp = getConnectionTypeIconInfo("rdp").id;
    expect(vnc).toBe("screen-share");
    expect(rdp).toBe("laptop");
    // Never two members of the monitor family again.
    expect([vnc, rdp].filter((id) => id.startsWith("monitor"))).toHaveLength(0);
  });

  it("no connection type borrows an activity-bar view glyph", async () => {
    const { REQUIRED_ITEMS, OPTIONAL_ITEMS } =
      await import("@/components/ActivityBar/activityBarItems");
    const viewGlyphs = [...REQUIRED_ITEMS, ...OPTIONAL_ITEMS].map((item) => item.iconName);
    // The Services view's server glyph is the agent glyph on purpose.
    const ownGlyphs = BUILTIN_TYPES.map((t) => getConnectionTypeIconInfo(t).id);
    for (const id of ownGlyphs) {
      expect(viewGlyphs, id).not.toContain(id);
    }
  });

  it("no direct connection type draws the agents' server glyph", () => {
    const agent = getConnectionTypeIconInfo("remote").id;
    for (const type of BUILTIN_TYPES) {
      expect(getConnectionTypeIconInfo(type).id, type).not.toBe(agent);
    }
  });

  it("Telnet is not the Connections view's network glyph", () => {
    expect(getConnectionTypeIconInfo("telnet").id).not.toBe("network");
  });
});
