/**
 * The leftover root service strip (#7858): Copy command copies and leaves the
 * strip; Set up agent… opens the setup and waits while one runs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { AgentLegacyServiceStrip } from "./AgentLegacyServiceStrip";

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: { success: vi.fn(), failure: vi.fn(), error: vi.fn(), info: vi.fn() },
  };
});
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

import { toast } from "@/components/ui";

const COMMAND = "systemctl disable --now termihub-agent";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

function render(props: Partial<React.ComponentProps<typeof AgentLegacyServiceStrip>> = {}) {
  const onSetupAgent = vi.fn();
  act(() => {
    root.render(
      <AgentLegacyServiceStrip
        agentId="a1"
        agentName="prod"
        command={COMMAND}
        onSetupAgent={onSetupAgent}
        {...props}
      />
    );
  });
  return onSetupAgent;
}

const byTestId = (id: string) =>
  container.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null;

describe("AgentLegacyServiceStrip", () => {
  it("names the risk and holds the root command behind a disclosure", () => {
    render();
    const strip = byTestId("agent-legacy-service-a1");
    expect(strip?.getAttribute("role")).toBe("region");
    expect(strip?.textContent).toContain("It runs the agent as root.");
    const details = byTestId("agent-legacy-service-command-a1");
    expect(details?.tagName).toBe("DETAILS");
    expect(details?.querySelector("code")?.textContent).toBe(COMMAND);
  });

  it("copies the command, confirms it and stays", async () => {
    render();
    await act(async () => {
      byTestId("agent-legacy-service-copy-a1")!.click();
    });
    expect(vi.mocked(writeText)).toHaveBeenCalledWith(COMMAND);
    expect(toast.success).toHaveBeenCalledWith("Root command copied to clipboard");
    expect(byTestId("agent-legacy-service-a1")).not.toBeNull();
  });

  it("says when the command could not be copied", async () => {
    vi.mocked(writeText).mockRejectedValueOnce(new Error("clipboard unavailable"));
    render();
    await act(async () => {
      byTestId("agent-legacy-service-copy-a1")!.click();
    });
    expect(toast.failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't copy the root command" })
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(byTestId("agent-legacy-service-a1")).not.toBeNull();
  });

  it("opens the setup", async () => {
    const onSetupAgent = render();
    await act(async () => {
      byTestId("agent-legacy-service-setup-a1")!.click();
    });
    expect(onSetupAgent).toHaveBeenCalledTimes(1);
  });

  it("waits for a setup that already runs", () => {
    render({ setupRunning: true });
    expect(byTestId("agent-legacy-service-setup-a1")?.disabled).toBe(true);
    expect(byTestId("agent-legacy-service-copy-a1")?.disabled).toBe(false);
  });
});
