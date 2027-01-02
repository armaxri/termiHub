/**
 * The tab menu offers "Reopen closed tab" (#9149) with its shortcut, in every
 * tab kind's close section, while a closed tab is remembered. It is the close
 * group's first row, so the menu still ends with its close rows (#9752).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const reopen = vi.fn();

import { ContextMenuContent, ContextMenuRoot, ContextMenuTrigger } from "@/components/ui";
import { getActionAccelerator } from "@/services/keybindings";
import {
  recordClosedTab,
  recordTabClose,
  resetClosedTabs,
  setReopenClosedTabHandler,
} from "@/utils/closedTabStack";
import { TabManagementClose } from "./TabManagementMenu";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function openMenu(bulk = false) {
  act(() =>
    root.render(
      <ContextMenuRoot>
        <ContextMenuTrigger asChild>
          <div data-testid="tab">tab</div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          {bulk ? (
            <TabManagementClose
              onClose={vi.fn()}
              onCloseOthers={vi.fn()}
              onCloseToRight={vi.fn()}
              onCloseAll={vi.fn()}
            />
          ) : (
            <TabManagementClose onClose={vi.fn()} />
          )}
        </ContextMenuContent>
      </ContextMenuRoot>
    )
  );
  act(() => {
    q("tab")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
    );
  });
}

beforeEach(() => {
  resetClosedTabs();
  reopen.mockClear();
  setReopenClosedTabHandler(reopen);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  setReopenClosedTabHandler(null);
  act(() => root.unmount());
  container.remove();
});

describe("tab menu Reopen closed tab (#9149)", () => {
  it("is left out while no tab was closed", () => {
    openMenu();
    expect(q("tab-context-close")).not.toBeNull();
    expect(q("tab-context-reopen-closed")).toBeNull();
  });

  it("is offered with its shortcut after a close, and reopens the tab", () => {
    recordClosedTab({
      title: "build",
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    openMenu();
    const item = q("tab-context-reopen-closed")!;
    // It names the tab that comes back, as the empty panel's button does (#10159).
    expect(item.textContent).toContain("Reopen “build”");
    expect(item.getAttribute("aria-disabled")).toBeNull();
    expect(item.querySelector(".ui-menu__shortcut")?.textContent).toBe(
      getActionAccelerator("reopen-closed-tab")
    );
    act(() => item.click());
    expect(reopen).toHaveBeenCalledTimes(1);
  });
});

/** Close a scratch buffer: a tab that cannot come back leaves a marker (#9149). */
function closeUnreopenable(title: string) {
  recordTabClose({
    title,
    connectionType: "local",
    config: { type: "local", config: {} },
    contentType: "editor",
    editorMeta: { filePath: "", isRemote: false, scratch: true },
  } as Parameters<typeof recordTabClose>[0]);
}

describe("tab menu Reopen when the newest close cannot come back (#10159)", () => {
  it("stays in place, greyed, and says why instead of offering a click", () => {
    recordClosedTab({
      title: "build",
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    closeUnreopenable("Output");
    openMenu();
    const item = q("tab-context-reopen-closed")!;
    expect(item.textContent).toContain("Reopen “Output”");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.hasAttribute("data-off-reason")).toBe(true);
    expect(item.querySelector(".ui-menu__off-reason")?.textContent).toBe(
      "“Output” can't be reopened: it had no file to open again"
    );
    // The reason is shown under the label, not only spoken (#10178).
    expect(item.querySelector(".ui-menu__description")?.textContent).toBe(
      "“Output” can't be reopened: it had no file to open again"
    );
    act(() => item.click());
    expect(reopen).not.toHaveBeenCalled();
  });
});

/** The open menu's rows, by test id, in order. */
function rowIds(): (string | undefined)[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(
    (el) => el.dataset.testid
  );
}

describe("the tab menu ends with its close rows (#9752)", () => {
  const remember = () =>
    recordClosedTab({
      title: "build",
      connectionType: "local",
      config: { type: "local", config: {} },
    });

  it("puts Reopen closed tab first in the close group, before Close tab", () => {
    remember();
    openMenu(true);
    expect(rowIds()).toEqual([
      "tab-context-reopen-closed",
      "tab-context-close",
      "tab-context-close-others",
      "tab-context-close-right",
      "tab-context-close-all",
    ]);
  });

  it("ends with Close all, with and without a closed tab to reopen", () => {
    openMenu(true);
    expect(rowIds().slice(-1)[0]).toBe("tab-context-close-all");
    act(() => root.render(<></>));
    remember();
    openMenu(true);
    expect(rowIds().slice(-1)[0]).toBe("tab-context-close-all");
  });

  it("ends with Close tab when the bulk closes are left out", () => {
    remember();
    openMenu();
    expect(rowIds().slice(-1)[0]).toBe("tab-context-close");
  });
});
