/**
 * Command palette tests (#1484), search ranking: fuzzy matches across commands and connections, the
 * network tools' search words, and runnable entries ahead of disabled ones.
 *
 * The connect flow itself is covered by useConnectSavedConnection's own tests;
 * here it is mocked so the palette's wiring is verified in isolation.
 */
import { describe, it, expect, vi } from "vitest";
import { useAppStore } from "@/store/appStore";
import {
  activeLabel,
  keydown,
  setStore,
  setupCommandPalette,
  typeInto,
} from "@/test/commandPaletteHarness";
import { settingAnchor } from "@/components/Settings/settingsAnchors";

vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: vi.fn(() => Promise.resolve()) }),
}));

setupCommandPalette();

describe("CommandPalette", () => {
  it("ranks a fuzzy-matched command to the top", () => {
    typeInto("new term");
    expect(activeLabel()).toBe("New terminal");
  });

  it("ranks a fuzzy-matched connection to the top", () => {
    typeInto("production");
    expect(activeLabel()).toBe("Production Server");
  });

  it("matches a connection by host", () => {
    typeInto("staging.example");
    expect(activeLabel()).toBe("Staging Box");
  });

  describe("network tools (#7089)", () => {
    const keys = () =>
      Array.from(document.querySelectorAll('[data-testid^="command-palette-item-"]')).map((row) =>
        row.getAttribute("data-testid")?.replace("command-palette-item-", "")
      );

    it.each([
      ["ping", "network-tool-ping"],
      ["dns", "network-tool-dns-lookup"],
      ["nslookup", "network-tool-dns-lookup"],
      ["dig", "network-tool-dns-lookup"],
      ["traceroute", "network-tool-traceroute"],
      ["tracert", "network-tool-traceroute"],
      ["port", "network-tool-port-scanner"],
      ["check port", "network-tool-port-scanner"],
      ["scan ports", "network-tool-port-scanner"],
      ["sweep", "network-tool-ping-sweep"],
      ["wake", "network-tool-wol"],
    ])("finds %s", (word, id) => {
      typeInto(word);
      expect(keys()).toContain(`command:${id}`);
    });

    it("opens the tool's tab on Enter, as the Network tools view does", () => {
      const openNetworkDiagnosticTab = vi.fn();
      setStore({ openNetworkDiagnosticTab });
      typeInto("dns lookup");
      expect(activeLabel()).toBe("DNS lookup…");
      keydown("Enter");
      expect(openNetworkDiagnosticTab).toHaveBeenCalledWith("dns-lookup");
    });

    it("names the port tool Port check", () => {
      typeInto("port check");
      expect(activeLabel()).toBe("Port check…");
    });
  });

  it("ranks an entry that can run above an equally good one that cannot (#6676)", () => {
    // Every match starts a word with "panel"; only Maximize panel can run here.
    typeInto("panel");
    expect(activeLabel()).toBe("Maximize panel");
    const active = document.querySelector('[role="option"][aria-selected="true"]');
    expect(active?.getAttribute("aria-disabled")).toBeNull();
    keydown("Enter");
    expect(useAppStore.getState().commandPaletteOpen).toBe(false);
  });

  describe("contiguous matches first, across every kind (#8536)", () => {
    const keys = () =>
      Array.from(document.querySelectorAll('[role="option"]'), (row) =>
        row.getAttribute("data-testid")?.replace("command-palette-item-", "")
      );

    it.each([
      ["theme", "setting:theme"],
      ["dark", "setting:theme"],
      ["help", "command:documentation"],
      ["docs", "command:documentation"],
      ["manual", "command:documentation"],
      ["changelog", "command:release-notes"],
      ["bug", "command:report-problem"],
      ["version", "command:about"],
      ["hotkeys", "command:show-shortcuts"],
      ["import", "command:import-from-tool"],
      ["restore", "command:restore-backup"],
    ])("puts %s's best match on top", (word, key) => {
      typeInto(word);
      expect(keys()[0]).toBe(key);
    });

    it("ranks New connection… in the top three for ssh", () => {
      typeInto("ssh");
      expect(keys().slice(0, 3)).toContain("command:new-connection");
    });

    it("opens Settings where the import and the backup live (#8535)", () => {
      const openSettingsTab = vi.fn();
      setStore({ openSettingsTab });
      typeInto("import from another tool");
      keydown("Enter");
      expect(openSettingsTab).toHaveBeenCalledWith({
        category: "import",
        section: "import-from-tool",
      });
      setStore({ commandPaletteOpen: true });
      typeInto("restore from backup");
      keydown("Enter");
      expect(openSettingsTab).toHaveBeenLastCalledWith({ category: "backup" });
    });
  });

  // #8736: a setting hit lands on the setting, not at the top of its page.
  it("opens Settings at the picked setting's field anchor", () => {
    const openSettingsTab = vi.fn();
    setStore({ openSettingsTab });
    typeInto("scrollback buffer");
    expect(activeLabel()).toBe("Scrollback buffer");
    keydown("Enter");
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "terminal",
      section: settingAnchor("scrollbackBuffer"),
    });
  });

  it("names the shortcuts overlay once, without its key's parenthetical (#6478)", () => {
    typeInto("keyboard shortcuts");
    const labels = Array.from(document.querySelectorAll(".command-palette__label"), (el) =>
      el.textContent?.trim()
    ).filter((l) => l?.startsWith("Show keyboard shortcuts"));
    expect(labels).toEqual(["Show keyboard shortcuts"]);
  });
});
