import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { commandIcon } from "@/services/commandIcons";
import { createRoot, Root } from "react-dom/client";
import { tooltipOf } from "@/test/tooltip";
import { RemoteDesktopToolbar, type FilesButtonState } from "./RemoteDesktopToolbar";
import type { MonitorRect, ScaleMode } from "@/types/remoteDesktop";
import { RELEASE_CHORD_ACTION, clearOverrides, setOverride } from "@/services/keybindings";
import { offReasonOf } from "@/test/offReason";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function handlers() {
  return {
    onSendCtrlAltDel: vi.fn(),
    onToggleClipboard: vi.fn(),
    onScaleModeChange: vi.fn(),
    onToggleFullscreen: vi.fn(),
    onDisconnect: vi.fn(),
  };
}

function render(
  overrides: Partial<{
    host: string;
    protocol: string;
    resolution: { width: number; height: number } | null;
    viewOnly: boolean;
    scaleMode: ScaleMode;
    monitors: MonitorRect[];
    viewport: number | null;
    onCycleViewport: () => void;
    filesButton: FilesButtonState;
    filesTitle: string;
    filesOpen: boolean;
    clipboardOpen: boolean;
    onToggleFiles: () => void;
    captured: boolean;
    scaleModes: readonly ScaleMode[];
    fullscreen: boolean;
    revealed: boolean;
    commandKey: "ctrl" | "meta" | null;
    onSendWindowsKey: () => void;
  }> = {},
  h = handlers()
) {
  act(() => {
    root.render(
      <RemoteDesktopToolbar
        host={overrides.host ?? "vnc-host"}
        protocol={overrides.protocol ?? "vnc"}
        resolution={
          overrides.resolution === undefined ? { width: 1920, height: 1080 } : overrides.resolution
        }
        viewOnly={overrides.viewOnly ?? false}
        scaleMode={overrides.scaleMode ?? "fit"}
        monitors={overrides.monitors}
        viewport={overrides.viewport}
        onCycleViewport={overrides.onCycleViewport}
        filesButton={overrides.filesButton}
        filesTitle={overrides.filesTitle}
        filesOpen={overrides.filesOpen}
        clipboardOpen={overrides.clipboardOpen}
        onToggleFiles={overrides.onToggleFiles}
        captured={overrides.captured}
        scaleModes={overrides.scaleModes}
        fullscreen={overrides.fullscreen}
        revealed={overrides.revealed}
        commandKey={overrides.commandKey}
        onSendWindowsKey={overrides.onSendWindowsKey}
        {...h}
      />
    );
  });
  return h;
}

/** Open a toolbar drop-down from the keyboard, as Radix does for Enter. */
function openMenu(testId: string) {
  const trigger = query(testId);
  if (!trigger) throw new Error(`no ${testId}`);
  act(() => {
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

describe("RemoteDesktopToolbar", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders the host badge and resolution", () => {
    render({ host: "desk-1", resolution: { width: 1280, height: 720 } });
    expect(query("remote-desktop-toolbar")?.textContent).toContain("desk-1");
    expect(container.querySelector(".rd-toolbar__res")?.textContent).toBe("1280×720");
  });

  it.each([false, true])(
    "explains the host and the hint in the shared Tooltip, never a native title (captured: %s, #9770)",
    (captured) => {
      render({ host: "desk-1", captured });
      expect(query("remote-desktop-toolbar")?.querySelectorAll("[title]")).toHaveLength(0);
      expect(tooltipOf(container.querySelector(".rd-toolbar__host"))).toBe("desk-1");
      const hint = query("remote-desktop-release-hint");
      // Its instructions are reachable from the keyboard too.
      expect(hint?.getAttribute("tabindex")).toBe("0");
      expect(tooltipOf(hint)).toContain("Ctrl+Shift+Alt");
    }
  );

  it("discloses the keyboard release chord (#4328)", () => {
    render({ captured: true });
    const hint = query("remote-desktop-release-hint");
    expect(hint?.textContent).toContain("Ctrl+Shift+Alt");
    expect(tooltipOf(hint)).toMatch(/return keyboard focus to termiHub/i);
  });

  it("shows a rebound release chord in the hint and its title (#4524)", () => {
    setOverride(RELEASE_CHORD_ACTION, { key: "", ctrl: true, alt: true });
    try {
      render({ captured: true });
      const hint = query("remote-desktop-release-hint");
      expect(hint?.querySelector("kbd")?.textContent).toBe("Ctrl+Alt");
      expect(tooltipOf(hint)).toBe("Press Ctrl+Alt to return keyboard focus to termiHub");
    } finally {
      clearOverrides();
    }
  });

  it("omits the resolution span before the first frame", () => {
    render({ resolution: null });
    expect(container.querySelector(".rd-toolbar__res")).toBeNull();
  });

  it("shows the full action set (incl. Ctrl+Alt+Del) when not view-only", () => {
    render({ viewOnly: false });
    expect(query("remote-desktop-cad")).not.toBeNull();
    expect(query("remote-desktop-clipboard-btn")).not.toBeNull();
    expect(query("remote-desktop-scale")).not.toBeNull();
    expect(query("remote-desktop-fullscreen")).not.toBeNull();
    expect(query("remote-desktop-disconnect")).not.toBeNull();
    expect(query("remote-desktop-viewonly")).toBeNull();
  });

  it.each([
    ["rdp", "lucide-laptop"],
    ["vnc", "lucide-screen-share"],
  ])("draws the %s type glyph beside the host, never the monitor (#8280)", (protocol, glyph) => {
    render({ protocol });
    const hostLabel = container.querySelector(".rd-toolbar__host");
    expect(hostLabel?.querySelector(`svg.${glyph}`)).not.toBeNull();
    expect(hostLabel?.querySelector("svg.lucide-monitor")).toBeNull();
  });

  it("draws Disconnect as the unplug, the one Disconnect glyph (#8274)", () => {
    render({ viewOnly: false });
    const disconnect = query("remote-desktop-disconnect");
    expect(disconnect?.querySelector("svg.lucide-unplug")).not.toBeNull();
    expect(disconnect?.querySelector("svg.lucide-log-out")).toBeNull();
  });

  it("hides Ctrl+Alt+Del and shows the view-only badge in view-only mode", () => {
    render({ viewOnly: true });
    expect(query("remote-desktop-cad")).toBeNull();
    expect(query("remote-desktop-viewonly")?.textContent).toContain("View only");
    // The clipboard/scale/fullscreen/disconnect actions remain available.
    expect(query("remote-desktop-clipboard-btn")).not.toBeNull();
    expect(query("remote-desktop-disconnect")).not.toBeNull();
  });

  it("puts the view-only badge with the host and keeps Disconnect last (#8477)", () => {
    render({ viewOnly: true });
    const bar = query("remote-desktop-toolbar")!;
    const children = Array.from(bar.children) as HTMLElement[];
    expect(children[0].classList.contains("rd-toolbar__host")).toBe(true);
    expect(children[1].dataset.testid).toBe("remote-desktop-viewonly");
    expect(children[children.length - 1].dataset.testid).toBe("remote-desktop-disconnect");
  });

  it("draws Send Ctrl+Alt+Del apart from the keyboard chip's glyph (#8477)", () => {
    render({ viewOnly: false, captured: true });
    const cad = query("remote-desktop-cad");
    expect(cad?.querySelector("svg.lucide-shield-ellipsis")).not.toBeNull();
    expect(cad?.querySelector("svg.lucide-keyboard")).toBeNull();
    expect(container.querySelectorAll("svg.lucide-keyboard")).toHaveLength(1);
  });

  it("draws Files with its own glyph, never the File browser's folder (#9769)", () => {
    render({ filesButton: "active", onToggleFiles: vi.fn() });
    const files = query("remote-desktop-files-btn");
    const glyph = files?.querySelector("svg");
    // The same glyph as the palette's "Files" command, from the meaning map.
    const expected = renderToStaticMarkup(
      createElement(commandIcon("remote-desktop-toggle-files"))
    );
    expect(expected).toContain("lucide-files");
    expect(glyph?.classList.contains("lucide-files")).toBe(true);
    for (const taken of ["lucide-folder-open", "lucide-folder-input", "lucide-download"]) {
      expect(files?.querySelector(`svg.${taken}`), taken).toBeNull();
    }
  });

  it("names the active scale mode on the scaling menu's trigger (#5836, #8477)", () => {
    render({ scaleMode: "pixel" });
    const scale = query("remote-desktop-scale");
    expect(scale?.textContent).toBe("1:1 pixel");
    expect(scale?.getAttribute("data-scale-mode")).toBe("pixel");
    expect(scale?.getAttribute("aria-label")).toBe("Scaling: 1:1 pixel");
    expect(scale?.getAttribute("aria-haspopup")).toBe("menu");
    expect(scale?.hasAttribute("title")).toBe(false);
  });

  it("lists the modes with the current one ticked and switches to the chosen one (#8477)", () => {
    const h = render({ scaleMode: "fit" });
    openMenu("remote-desktop-scale");
    const menu = document.querySelector('[data-testid="remote-desktop-scale-menu"]');
    const rows = Array.from(menu?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
    expect(rows.map((r) => r.textContent)).toEqual([
      "Fit to tab",
      "1:1 pixel",
      "Resize remote to tab",
    ]);
    expect(rows.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(rows[0].querySelector("svg.lucide-check")).not.toBeNull();
    // The open menu keeps the hover toolbar shown.
    expect(query("remote-desktop-toolbar")?.classList.contains("rd-toolbar--revealed")).toBe(true);
    act(() => rows[2].click());
    expect(h.onScaleModeChange).toHaveBeenCalledWith("match");
  });

  it("offers only the session's scale modes", () => {
    render({ scaleMode: "fit", scaleModes: ["fit", "pixel"] });
    openMenu("remote-desktop-scale");
    expect(
      Array.from(document.querySelectorAll('[role="menuitemradio"]')).map((r) => r.textContent)
    ).toEqual(["Fit to tab", "1:1 pixel"]);
  });

  it("offers Exit full screen while the desktop fills the screen (#8477)", () => {
    render({ fullscreen: false });
    let btn = query("remote-desktop-fullscreen");
    expect(btn?.getAttribute("aria-label")).toBe("Full screen");
    expect(btn?.getAttribute("aria-pressed")).toBe("false");
    expect(btn?.querySelector("svg.lucide-maximize")).not.toBeNull();
    render({ fullscreen: true, captured: true });
    btn = query("remote-desktop-fullscreen");
    expect(btn?.getAttribute("aria-label")).toBe("Exit full screen");
    expect(btn?.getAttribute("aria-pressed")).toBe("true");
    expect(btn?.querySelector("svg.lucide-minimize")).not.toBeNull();
    // With the keyboard held by the remote, the hint says how to leave.
    expect(tooltipOf(query("remote-desktop-release-hint"))).toMatch(
      /Exit full screen is on this toolbar/
    );
  });

  it("says the keyboard goes to the remote desktop while the canvas holds it (#5836)", () => {
    render({ captured: true });
    const hint = query("remote-desktop-release-hint");
    expect(hint?.getAttribute("data-state")).toBe("captured");
    expect(hint?.textContent).toBe("Keyboard goes to the remote · press Ctrl+Shift+Alt to release");
    expect(hint?.querySelector("kbd")?.textContent).toBe("Ctrl+Shift+Alt");
  });

  it("says the keyboard goes to termiHub until the desktop is clicked (#5836)", () => {
    render({ captured: false });
    const hint = query("remote-desktop-release-hint");
    expect(hint?.getAttribute("data-state")).toBe("released");
    expect(hint?.textContent).toBe("Keyboard to termiHub · click the desktop to type");
    expect(tooltipOf(hint)).toContain("Ctrl+Shift+Alt");
  });

  it("shows no keyboard state in a view-only session, which sends no keys (#5836)", () => {
    render({ viewOnly: true, captured: true });
    expect(query("remote-desktop-release-hint")).toBeNull();
  });

  it("marks the toolbar revealed so it shows without hover (#5836)", () => {
    render({ revealed: true });
    const bar = query("remote-desktop-toolbar");
    expect(bar?.classList.contains("rd-toolbar--revealed")).toBe(true);
    expect(bar?.getAttribute("data-revealed")).toBe("true");
    render({ revealed: false });
    expect(query("remote-desktop-toolbar")?.classList.contains("rd-toolbar--revealed")).toBe(false);
  });

  it("routes each toolbar action to its handler", () => {
    const h = render({ viewOnly: false });
    act(() => query("remote-desktop-cad")?.click());
    expect(h.onSendCtrlAltDel).toHaveBeenCalledOnce();
    act(() => query("remote-desktop-clipboard-btn")?.click());
    expect(h.onToggleClipboard).toHaveBeenCalledOnce();
    act(() => query("remote-desktop-fullscreen")?.click());
    expect(h.onToggleFullscreen).toHaveBeenCalledOnce();
    act(() => query("remote-desktop-disconnect")?.click());
    expect(h.onDisconnect).toHaveBeenCalledOnce();
  });

  describe("multi-monitor viewport selector (#3696)", () => {
    const monitors: MonitorRect[] = [
      { x: 0, y: 0, width: 1920, height: 1080, primary: true, scale: 100 },
      { x: 1920, y: 0, width: 1280, height: 1024, primary: false, scale: 100 },
    ];

    it("is hidden for a single-monitor session", () => {
      render({ onCycleViewport: vi.fn() });
      expect(query("remote-desktop-monitor")).toBeNull();
      render({ monitors: [monitors[0]], onCycleViewport: vi.fn() });
      expect(query("remote-desktop-monitor")).toBeNull();
    });

    it("shows all monitors and cycles on click", () => {
      const onCycleViewport = vi.fn();
      render({ monitors, viewport: null, onCycleViewport });
      const btn = query("remote-desktop-monitor") as HTMLButtonElement;
      expect(btn.textContent).toContain("All");
      expect(btn.getAttribute("aria-label")).toBe("Showing: All monitors (2)");
      act(() => btn.click());
      expect(onCycleViewport).toHaveBeenCalledTimes(1);
    });

    it("names the shown monitor", () => {
      render({ monitors, viewport: 1, onCycleViewport: vi.fn() });
      const btn = query("remote-desktop-monitor") as HTMLButtonElement;
      expect(btn.textContent).toContain("2/2");
      expect(btn.getAttribute("aria-label")).toBe("Showing: Monitor 2 (1280×1024)");
    });
  });

  describe("Files button (#4192)", () => {
    it("is hidden by default and in view-only sessions", () => {
      render({ onToggleFiles: vi.fn() });
      expect(query("remote-desktop-files-btn")).toBeNull();
      render({ filesButton: "hidden", onToggleFiles: vi.fn() });
      expect(query("remote-desktop-files-btn")).toBeNull();
    });

    it("sits after Clipboard and toggles the popover when active", () => {
      const onToggleFiles = vi.fn();
      render({ filesButton: "active", onToggleFiles });
      const btn = query("remote-desktop-files-btn") as HTMLButtonElement;
      const clipboard = query("remote-desktop-clipboard-btn") as HTMLElement;
      expect(
        clipboard.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(btn.disabled).toBe(false);
      act(() => btn.click());
      expect(onToggleFiles).toHaveBeenCalledOnce();
      expect(query("remote-desktop-files-warning")).toBeNull();
    });

    it("is unavailable with the reason as tooltip when there is no route", () => {
      const onToggleFiles = vi.fn();
      render({ filesButton: "disabled", filesTitle: "Add a jump host", onToggleFiles });
      const btn = query("remote-desktop-files-btn") as HTMLButtonElement;
      // aria-disabled, not disabled: it stays keyboard-reachable (#7622).
      expect(btn.disabled).toBe(false);
      expect(btn.getAttribute("aria-disabled")).toBe("true");
      // The reason is its description and the tooltip its own focus opens.
      expect(btn.getAttribute("aria-label")).toBe("Files");
      expect(offReasonOf(btn)).toBe("Add a jump host");
      act(() => btn.focus());
      expect(document.activeElement).toBe(btn);
      expect(document.querySelector(".ui-tooltip__content")?.textContent).toContain(
        "Add a jump host"
      );
      act(() => btn.click());
      expect(onToggleFiles).not.toHaveBeenCalled();
    });

    it("has no description and opens the popover while a route exists", () => {
      render({ filesButton: "active", filesTitle: "Files", onToggleFiles: vi.fn() });
      const btn = query("remote-desktop-files-btn") as HTMLButtonElement;
      expect(btn.hasAttribute("aria-describedby")).toBe(false);
      expect(btn.hasAttribute("aria-disabled")).toBe(false);
    });

    it("names each icon-only action in a tooltip (rd-tab-1, #7524)", () => {
      render({ filesButton: "active", onToggleFiles: vi.fn() });
      for (const [id, label] of [
        ["remote-desktop-cad", "Send Ctrl+Alt+Del"],
        ["remote-desktop-clipboard-btn", "Clipboard"],
        ["remote-desktop-fullscreen", "Full screen"],
        ["remote-desktop-disconnect", "Disconnect"],
      ] as const) {
        const btn = query(id)!;
        expect(btn.getAttribute("aria-label")).toBe(label);
        expect(btn.hasAttribute("title")).toBe(false);
        act(() => btn.focus());
        expect(document.querySelector(".ui-tooltip__content")?.textContent).toContain(label);
        act(() => btn.blur());
      }
    });

    it("holds a toggle's tooltip shut while its popover is open (#9292)", () => {
      // The tooltip opens below the button, right over the popover's header
      // and its close button, so it stays shut while that popover shows.
      render({
        filesButton: "active",
        onToggleFiles: vi.fn(),
        filesOpen: true,
        clipboardOpen: true,
      });
      for (const id of ["remote-desktop-files-btn", "remote-desktop-clipboard-btn"]) {
        const btn = query(id)!;
        act(() => btn.focus());
        expect(document.querySelector(".ui-tooltip__content"), id).toBeNull();
        act(() => btn.blur());
      }
      // Closed again, each names itself as before.
      render({ filesButton: "active", onToggleFiles: vi.fn() });
      for (const [id, label] of [
        ["remote-desktop-files-btn", "Files"],
        ["remote-desktop-clipboard-btn", "Clipboard"],
      ] as const) {
        const btn = query(id)!;
        act(() => btn.focus());
        expect(document.querySelector(".ui-tooltip__content")?.textContent, id).toContain(label);
        act(() => btn.blur());
      }
    });

    it("carries the warning triangle when the route's host refused (#8477)", () => {
      render({ filesButton: "warning", filesTitle: "SFTP is not enabled", onToggleFiles: vi.fn() });
      expect(query("remote-desktop-files-btn")?.getAttribute("data-state")).toBe("warning");
      // A glyph, so the warning does not differ by colour alone.
      const mark = query("remote-desktop-files-warning");
      expect(mark?.querySelector("svg.lucide-triangle-alert")).not.toBeNull();
    });

    it("names the monitor selector and More actions in the shared tooltip (#8477)", () => {
      render({
        monitors: [
          { x: 0, y: 0, width: 1920, height: 1080, primary: true, scale: 100 },
          { x: 1920, y: 0, width: 1280, height: 1024, primary: false, scale: 100 },
        ],
        onCycleViewport: vi.fn(),
      });
      for (const id of ["remote-desktop-monitor", "remote-desktop-scale"]) {
        const btn = query(id)!;
        expect(btn.hasAttribute("title"), id).toBe(false);
        act(() => btn.focus());
        expect(document.querySelector(".ui-tooltip__content"), id).not.toBeNull();
        act(() => btn.blur());
      }
    });
  });

  describe("⌘ Command key (#6930)", () => {
    it("says ⌘ is sent as Ctrl and offers the Windows key", () => {
      const onSendWindowsKey = vi.fn();
      render({ captured: true, commandKey: "ctrl", onSendWindowsKey });
      const hint = query("remote-desktop-release-hint");
      expect(hint?.textContent).toContain("⌘ = Ctrl");
      expect(hint?.getAttribute("data-command-key")).toBe("ctrl");
      expect(tooltipOf(hint)).toMatch(/⌘ is sent as Ctrl/);
      const winKey = query("remote-desktop-windows-key");
      expect(winKey?.getAttribute("aria-label")).toBe("Send Windows key");
      act(() => winKey?.click());
      expect(onSendWindowsKey).toHaveBeenCalledTimes(1);
    });

    it("says ⌘ is the Windows key and drops the extra action when chosen", () => {
      render({ captured: true, commandKey: "meta", onSendWindowsKey: vi.fn() });
      expect(query("remote-desktop-command-hint")?.textContent).toBe("⌘ = Windows key");
      expect(query("remote-desktop-windows-key")).toBeNull();
    });

    it("says nothing about ⌘ off macOS", () => {
      render({ captured: true, commandKey: null, onSendWindowsKey: vi.fn() });
      expect(query("remote-desktop-command-hint")).toBeNull();
      expect(query("remote-desktop-windows-key")).toBeNull();
      expect(tooltipOf(query("remote-desktop-release-hint"))).toBe(
        "Press Ctrl+Shift+Alt to return keyboard focus to termiHub"
      );
    });

    it("hides the Windows key action on a view-only session", () => {
      render({ viewOnly: true, commandKey: "ctrl", onSendWindowsKey: vi.fn() });
      expect(query("remote-desktop-windows-key")).toBeNull();
    });
  });
});
