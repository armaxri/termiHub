/**
 * New service ▸ <kind> hands the keyboard to the editor it opens (#6258): the
 * menu must not take the focus back to its "New service" button, and the new
 * form can be typed into at once. Closing the menu with Escape still returns
 * the focus to the button.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([])),
  listAgentAddresses: vi.fn(() => Promise.resolve({ supported: true, addresses: [] })),
  keepEmbeddedServerRunning: vi.fn(() => Promise.resolve()),
}));

import { FileServerEditor } from "@/components/ServiceEditor/FileServerEditor";
import { useAppStore } from "@/store/appStore";
import { seedAgentsRegion, setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { typeInto } from "@/test/dirtyDismiss";
import { flushAsync } from "@/test/flushAsync";
import { seedLayoutState } from "@/test/layoutState";
import { withTooltip } from "@/test/tooltip";
import type { ServerEditorMeta } from "@/types/terminal";
import { clearEditorBuffers } from "@/utils/editorBufferRegistry";
import { ServicesSidebar } from "./ServicesSidebar";
import { useServicesView } from "./servicesView";

const TAB = "tab-1";
const PANEL = "panel-1";

let container: HTMLDivElement;
let root: Root;
let openEditor: (meta: ServerEditorMeta) => void = () => {};

/** Stands in for the tab area: shows the editor the sidebar asked for. */
function EditorHost() {
  const [meta, setMeta] = useState<ServerEditorMeta | null>(null);
  openEditor = setMeta;
  return meta ? <FileServerEditor tabId={TAB} meta={meta} isVisible={true} /> : null;
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

/** The events a real click fires, in order (as the test bridge does). */
function clickLikeAUser(el: HTMLElement) {
  const init = { bubbles: true, cancelable: true, button: 0 };
  el.dispatchEvent(new PointerEvent("pointerdown", init));
  el.dispatchEvent(new MouseEvent("mousedown", init));
  el.dispatchEvent(new PointerEvent("pointerup", init));
  el.dispatchEvent(new MouseEvent("mouseup", init));
  el.dispatchEvent(new MouseEvent("click", init));
}

async function openNewMenu() {
  await act(async () => clickLikeAUser(q("service-new-btn")!));
  await flushAsync();
  expect(q("service-new-server-http")).not.toBeNull();
}

/** Let the menu finish closing (Radix hands focus back on a timer). */
async function settle() {
  for (let i = 0; i < 3; i += 1) await flushAsync();
}

/**
 * Wait until the closed menu has handed the focus on (#6738). Radix does that
 * from a `setTimeout(…, 0)` it starts when the menu unmounts, announced by a
 * `focusScope.autoFocusOnUnmount` event on the menu element; `flushAsync`
 * only runs timers that are already due, so on a cold run it could return
 * first, with the focus still on the body. This listener is added before
 * Radix's own, so by the time it has run and the wait returns, Radix has
 * moved the focus.
 */
function watchFocusHandOff(menu: Element): () => Promise<void> {
  let handedOff = false;
  menu.addEventListener("focusScope.autoFocusOnUnmount", () => (handedOff = true), {
    once: true,
  });
  return async () => {
    await act(async () => {
      await vi.waitFor(() => expect(handedOff, "the menu never handed the focus on").toBe(true), {
        timeout: 5000,
      });
    });
    await flushAsync();
  };
}

/** The focused element's test id (or its tag), so a failure prints one word. */
function focused(): string {
  const el = document.activeElement;
  if (!el) return "(none)";
  return el.getAttribute("data-testid") ?? el.tagName.toLowerCase();
}

setupAgentsRegion();

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  clearEditorBuffers();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    openServerEditorTab: vi.fn((_id: string | null, meta?: Partial<ServerEditorMeta>) =>
      openEditor({ serverId: null, ...meta })
    ),
  });
  useServicesView.setState(useServicesView.getInitialState());
  seedAgentsRegion({ remoteAgents: [] });
  seedLayoutState({
    rootPanel: { type: "leaf", id: PANEL, tabs: [{ id: TAB }], activeTabId: TAB } as never,
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState(useAppStore.getInitialState());
});

async function render() {
  await act(async () =>
    root.render(
      withTooltip(
        <>
          <ServicesSidebar />
          <EditorHost />
        </>
      )
    )
  );
  await flushAsync();
}

describe("New service ▸ a kind (#6258)", () => {
  it("leaves the focus in the new editor, whose name can be typed at once", async () => {
    await render();
    await openNewMenu();
    const handOff = watchFocusHandOff(q("service-new-server-http")!.closest('[role="menu"]')!);
    await act(async () => clickLikeAUser(q("service-new-server-http")!));
    await handOff();

    expect(q("server-editor")).not.toBeNull();
    // The editor asks for the folder first; the menu does not take it back.
    expect(focused()).toBe("server-dialog-root");

    const name = q("server-dialog-name") as HTMLInputElement;
    act(() => name.focus());
    expect(focused()).toBe("server-dialog-name");
    typeInto("server-dialog-name", "Team files");
    await flushAsync();
    expect((q("server-dialog-name") as HTMLInputElement).value).toBe("Team files");
    expect(focused()).toBe("server-dialog-name");
  });

  it("still returns the focus to the button when the menu is closed with Escape", async () => {
    await render();
    const trigger = q("service-new-btn")!;
    act(() => trigger.focus());
    await act(async () =>
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })
      )
    );
    await flushAsync();
    const item = q("service-new-server-http")!;
    await act(async () =>
      item.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      )
    );
    await settle();

    expect(q("service-new-server-http")).toBeNull();
    expect(q("server-editor")).toBeNull();
    // Radix restores the focus on a timer, which a loaded runner can delay.
    // Wait inside act(): the focused button opens its tooltip, and that update
    // (and the tooltip's positioning after it) logged act() warnings with their
    // long stacks, over the file's console budget (#3356).
    await act(async () => {
      await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
    });
    await settle();
  });
});
