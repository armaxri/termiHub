import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { useAppStore } from "@/store/appStore";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { AgentStatusMarkers } from "./AgentStatusMarkers";
import { UNVERIFIED_AGENT_DESCRIPTION } from "./AgentUnverifiedBadge";

/**
 * #8042: an unverified agent with an update shows one marker in a narrow row,
 * whose tooltip lists both; the stylesheet swaps the looks by the row's width.
 */

const AGENT_ID = "agent-1";
let container: HTMLDivElement;
let root: Root;

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function render(unverified: boolean, showUpdate = true) {
  await act(async () => {
    root.render(
      <AgentStatusMarkers agentId={AGENT_ID} unverified={unverified} showUpdate={showUpdate} />
    );
  });
}

setupAgentsRegion();

describe("AgentStatusMarkers (#8042)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({
      agentUpdates: {
        [AGENT_ID]: { currentVersion: "0.1.0", availableVersion: "0.2.0", staged: true },
      },
      agentUpdatesDismissed: {},
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("adds one marker whose tooltip lists both when unverified with an update", async () => {
    await render(true);
    expect(byTestId(`agent-unverified-badge-${AGENT_ID}`)).not.toBeNull();
    expect(byTestId(`agent-update-marker-${AGENT_ID}`)).not.toBeNull();
    const merged = byTestId(`agent-status-marker-${AGENT_ID}`);
    expect(merged?.getAttribute("title")).toBe(
      `${UNVERIFIED_AGENT_DESCRIPTION}\nUpdate to v0.2.0 available`
    );
    expect(merged?.getAttribute("aria-label")).toBe(merged?.getAttribute("title"));
  });

  it("has nothing to merge with only one of the two", async () => {
    await render(false);
    expect(byTestId(`agent-update-marker-${AGENT_ID}`)).not.toBeNull();
    expect(byTestId(`agent-status-marker-${AGENT_ID}`)).toBeNull();
    await render(true, false);
    expect(byTestId(`agent-unverified-badge-${AGENT_ID}`)).not.toBeNull();
    expect(byTestId(`agent-status-marker-${AGENT_ID}`)).toBeNull();
  });

  it("shows the merged marker only in a narrow row, in place of the two", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "AgentStatusMarkers.css"),
      "utf8"
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    expect(css).toMatch(/\.agent-status-marker\s*\{[^}]*display:\s*none/u);
    const narrow = css.slice(css.indexOf("@container agent-row (max-width: 299px)"));
    expect(narrow).toMatch(/\.agent-status-marker\s*\{\s*display:\s*inline-flex/u);
    expect(narrow).toMatch(
      /:has\(> \.agent-status-marker\)\s*> :is\(\.agent-unverified-badge, \.agent-update-marker\)\s*\{\s*display:\s*none/u
    );
  });
});
