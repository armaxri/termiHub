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
    await act(async () => clickLikeAUser(q("service-new-server-http")!));
    await settle();

    expect(q("server-editor")).not.toBeNull();
    // The editor asks for the folder first; the menu does not take it back.
    expect(document.activeElement).toBe(q("server-dialog-root"));
    expect(document.activeElement).not.toBe(q("service-new-btn"));

    const name = q("server-dialog-name") as HTMLInputElement;
    act(() => name.focus());
    expect(document.activeElement).toBe(name);
    typeInto("server-dialog-name", "Team files");
    await flushAsync();
    expect((q("server-dialog-name") as HTMLInputElement).value).toBe("Team files");
    expect(document.activeElement).toBe(q("server-dialog-name"));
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
