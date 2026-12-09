import { describe, it, expect, vi, beforeEach } from "vitest";

const platform = vi.hoisted(() => ({ mac: false }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isMac: () => platform.mac,
}));

import { invoke } from "@tauri-apps/api/core";
import { buildCommands } from "./commands";
import { CONTEXT_COMMANDS } from "./contextCommands";
import { clearOverrides, getActionAccelerator, getDefaultBindings } from "./keybindings";

function quitCommand() {
  return buildCommands().find((c) => c.id === "quit-app");
}

describe('"Quit termiHub" command (#7187)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearOverrides();
    platform.mac = false;
  });

  it("ships unbound on every platform (Ctrl+Shift+Q is Close tab group)", () => {
    const binding = getDefaultBindings().find((b) => b.action === "quit-app");
    expect(binding?.label).toBe("Quit termiHub");
    expect(binding?.macDefault).toBeNull();
    expect(binding?.winLinuxDefault).toBeNull();
    expect(binding?.configurable).toBe(true);
    expect(getActionAccelerator("quit-app")).toBeNull();
  });

  it("is in the palette on Windows and Linux and asks the backend quit coordinator", () => {
    const command = quitCommand();
    expect(command?.label).toBe("Quit termiHub");
    expect(command?.available).toBe(true);
    command!.run();
    expect(invoke).toHaveBeenCalledWith("request_app_quit");
  });

  it("is not in the palette on macOS, which quits from its app menu", () => {
    platform.mac = true;
    expect(quitCommand()).toBeUndefined();
  });

  it("runs the same quit from a user-bound key", () => {
    CONTEXT_COMMANDS["quit-app"].run();
    expect(invoke).toHaveBeenCalledWith("request_app_quit");
  });
});
