/**
 * Tests for the command palette's command registry (#1484).
 *
 * The registry is sourced from the keybinding actions so labels and
 * accelerators have a single source of truth; only actions with a runner are
 * surfaced, and running a command invokes the matching store action.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { PALETTE_COMMAND_RUNNERS, buildCommands, commandUnavailableNotice } from "./commands";
import { APP_COMMAND_BINDINGS, getActionAccelerator, clearOverrides } from "./keybindings";
import { buildAppCommands } from "./appCommands";
import { useAppStore } from "@/store/appStore";

describe("buildCommands", () => {
  beforeEach(() => {
    clearOverrides();
    useAppStore.setState({ ...useAppStore.getInitialState() });
  });

  it("sources label and accelerator from the keybinding action", () => {
    const commands = buildCommands();
    const newTerminal = commands.find((c) => c.id === "new-terminal");
    expect(newTerminal).toBeDefined();
    expect(newTerminal!.label).toBe("New terminal");
    // Accelerator comes straight from the keybinding service — no duplication.
    expect(newTerminal!.accelerator).toBe(getActionAccelerator("new-terminal"));
  });

  it("only surfaces actions that have a runner", () => {
    const ids = buildCommands().map((c) => c.id);
    // Runnable, store-only commands are present…
    expect(ids).toContain("toggle-sidebar");
    expect(ids).toContain("open-settings");
    expect(ids).toContain("zoom-in");
    // …as are the context-bound commands added in #1527…
    expect(ids).toContain("close-tab");
    expect(ids).toContain("next-tab");
    expect(ids).toContain("prev-tab");
    expect(ids).toContain("focus-up");
    expect(ids).toContain("clear-terminal");
    expect(ids).toContain("find-in-terminal");
    // …including the multi-window tear-out command (#1901)…
    expect(ids).toContain("move-tab-to-new-window");
    // …and the top-level New window command (#1902)…
    expect(ids).toContain("new-window");
    // …and the tab-group nav/close commands…
    expect(ids).toContain("new-tab-group");
    expect(ids).toContain("close-tab-group");
    expect(ids).toContain("next-tab-group");
    expect(ids).toContain("prev-tab-group");
    // …and the clipboard actions now delegate to the focused terminal…
    expect(ids).toContain("copy");
    expect(ids).toContain("paste");
    expect(ids).toContain("select-all");
    // …while the palette's own shortcut has no runner and stays out.
    expect(ids).not.toContain("command-palette");
  });

  it("lists the keyboard panel resize commands (#8865)", () => {
    const commands = buildCommands();
    for (const [id, label] of [
      ["grow-panel-width", "Grow panel width"],
      ["shrink-panel-width", "Shrink panel width"],
      ["grow-panel-height", "Grow panel height"],
      ["shrink-panel-height", "Shrink panel height"],
    ]) {
      const cmd = commands.find((c) => c.id === id);
      expect(cmd?.label).toBe(label);
      expect(cmd?.accelerator).toBe(getActionAccelerator(id));
    }
  });

  it("runs the matching store action", () => {
    const toggleSidebar = vi.fn();
    useAppStore.setState({ toggleSidebar });
    const cmd = buildCommands().find((c) => c.id === "toggle-sidebar");
    cmd!.run();
    expect(toggleSidebar).toHaveBeenCalledOnce();
  });

  it("runs openNewWindow for the New window command (#1902)", () => {
    const openNewWindow = vi.fn();
    useAppStore.setState({ openNewWindow });
    const cmd = buildCommands().find((c) => c.id === "new-window");
    expect(cmd).toBeDefined();
    expect(cmd!.label).toBe("New window");
    cmd!.run();
    expect(openNewWindow).toHaveBeenCalledOnce();
  });

  it("marks store-only commands as always available", () => {
    const cmd = buildCommands().find((c) => c.id === "toggle-sidebar");
    expect(cmd!.available).toBe(true);
  });

  it("marks context-bound commands unavailable when no target applies", () => {
    // Fresh state: empty active panel, single leaf, no terminal — every
    // context-bound command is a no-op and reports itself unavailable.
    const commands = buildCommands();
    for (const id of ["close-tab", "next-tab", "focus-up", "clear-terminal", "find-in-terminal"]) {
      expect(commands.find((c) => c.id === id)!.available).toBe(false);
    }
  });

  it("marks a context-bound command available once its target exists", () => {
    useAppStore.getState().addTab("Shell", "local");
    const available = buildCommands().find((c) => c.id === "close-tab")!.available;
    expect(available).toBe(true);
  });
});

describe("app command runners (#9653)", () => {
  beforeEach(() => {
    clearOverrides();
    useAppStore.setState({ ...useAppStore.getInitialState() });
  });

  it("are available exactly while the palette offers the command", () => {
    const offered = new Set(buildAppCommands().map((command) => command.id));
    for (const { action } of APP_COMMAND_BINDINGS) {
      expect(PALETTE_COMMAND_RUNNERS[action].isAvailable(), action).toBe(offered.has(action));
    }
  });

  it("give the reason the palette does not offer them", () => {
    const leave = PALETTE_COMMAND_RUNNERS["leave-workspace"];
    expect(leave.isAvailable()).toBe(false);
    expect(leave.unavailableReason).toBe("You're not in a workspace");
    const review = PALETTE_COMMAND_RUNNERS["review-plugin-updates"];
    expect(review.isAvailable()).toBe(false);
    expect(review.unavailableReason).toBe("No plugin updates waiting");
    expect(PALETTE_COMMAND_RUNNERS["new-connection"].unavailableReason).toBeUndefined();
  });

  it("say a key's notice with the command's name", () => {
    expect(commandUnavailableNotice("Leave workspace", "You're not in a workspace")).toBe(
      "Leave workspace: you're not in a workspace"
    );
    expect(commandUnavailableNotice("Open", "SSH is off")).toBe("Open: SSH is off");
  });
});
