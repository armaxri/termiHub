import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DeleteMenuItem,
  DuplicateMenuItem,
  EditMenuItem,
  RenameMenuItem,
  ShowInHistoryMenuItem,
} from "./RowMenuItems";
import { MenuItem, MenuSub, MenuSubContent, MenuSubTrigger } from "./Menu";
import { RowMenu } from "./RowMenu";
import { TooltipProvider } from "./Tooltip";
import { TreeListRow } from "@/components/Sidebar/TreeListRow";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useInlineRename } from "@/hooks/useInlineRename";
import { flushAsync } from "@/test/flushAsync";
import {
  chooseMenuItem,
  closeMenus,
  expectOneRowMenu,
  keyDown,
  openMenuEntries,
  openMoreMenu,
  pressOnRow,
  renameField,
  rightClick,
  typeIn,
} from "@/test/rowMenuContract";

interface Item {
  id: string;
  name: string;
}

interface ListProps {
  initial: Item[];
  onEdit?: (id: string) => void;
  onDelete?: (id: string) => void;
  onRename?: (id: string, name: string) => void;
}

/** A saved-item list built the way every list must be (#7908). */
function List({ initial, onEdit = vi.fn(), onDelete = vi.fn(), onRename = vi.fn() }: ListProps) {
  const [items, setItems] = useState(initial);
  const renaming = useInlineRename({
    rename: (id, name) => {
      onRename(id, name);
      setItems((all) => all.map((i) => (i.id === id ? { ...i, name } : i)));
    },
    focusRow: (id) => nav.focusRow(items.findIndex((i) => i.id === id)),
  });
  const nav = useFlatRovingNav<Item, HTMLElement>(
    items,
    (i) => i.name,
    (i) => onEdit(i.id),
    {
      onRename: (i) => renaming.start(i.id),
      onDelete: (i) => onDelete(i.id),
    }
  );
  return (
    <div role="tree" onKeyDown={nav.onKeyDown}>
      {items.map((item, index) => {
        const { ref, ...roving } = nav.getItemProps(index);
        const menu = (
          <>
            <MenuItem onSelect={() => {}}>Run</MenuItem>
            <EditMenuItem onSelect={() => onEdit(item.id)} enterOpens />
            <RenameMenuItem onSelect={() => renaming.start(item.id)} testId={`rename-${item.id}`} />
            <DuplicateMenuItem onSelect={() => {}} />
            <ShowInHistoryMenuItem onSelect={() => {}} />
            <DeleteMenuItem onSelect={() => onDelete(item.id)} />
          </>
        );
        // The shared list row builds its menus with RowMenu (#8147).
        return (
          <TreeListRow
            key={item.id}
            menu={menu}
            name={item.name}
            icon={null}
            details={[]}
            rowProps={{ ref, ...roving }}
            indentPx={8}
            rename={renaming.fieldFor(item.id, item.name)}
            testId={`row-${item.id}`}
            moreTestId={`more-${item.id}`}
          />
        );
      })}
    </div>
  );
}

const ITEMS: Item[] = [
  { id: "a", name: "Alpha" },
  { id: "b", name: "Beta" },
];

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
  document.body.innerHTML = "";
});

function render(ui: React.ReactElement) {
  act(() => root.render(<TooltipProvider>{ui}</TooltipProvider>));
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="row-${id}"]`)!;

describe("RowMenu (#7908)", () => {
  it("shows the same items by right-click, by … and by Shift+F10, in the shared words", () => {
    render(<List initial={ITEMS} />);
    const entries = expectOneRowMenu(row("a"));
    expect(entries.map((e) => e.replace(/(Enter|F2|Delete)$/, "").trim())).toEqual([
      "Run",
      "Edit…",
      "Rename",
      "Duplicate",
      "Show in History",
      "---",
      "Delete…",
    ]);
  });

  it("names the … button after the row", () => {
    render(<List initial={ITEMS} />);
    // Beside the row button, in the row's wrapper.
    const wrapper = row("b").parentElement!;
    expect(wrapper.querySelector("[data-row-menu-button]")?.getAttribute("aria-label")).toBe(
      "More actions for Beta"
    );
  });

  it("shows the key hints from the one keymap", () => {
    render(<List initial={ITEMS} />);
    rightClick(row("a"));
    expect(openMenuEntries()).toEqual(
      expect.arrayContaining(["Edit…Enter", "RenameF2", "Delete…Delete"])
    );
  });

  it("deletes with Delete and Backspace on the focused row", () => {
    const onDelete = vi.fn();
    render(<List initial={ITEMS} onDelete={onDelete} />);
    pressOnRow(row("b"), "Delete");
    pressOnRow(row("a"), "Backspace");
    expect(onDelete.mock.calls).toEqual([["b"], ["a"]]);
  });

  it("announces the row keys", () => {
    render(<List initial={ITEMS} />);
    expect(row("a").getAttribute("aria-keyshortcuts")).toBe("Shift+F10 F2 Delete");
  });

  it("renames in place with F2: Enter saves and focus returns to the row", () => {
    const onRename = vi.fn();
    render(<List initial={ITEMS} onRename={onRename} />);
    pressOnRow(row("a"), "F2");
    const field = renameField()!;
    expect(field.getAttribute("aria-label")).toBe("Rename Alpha");
    expect(document.activeElement).toBe(field);
    typeIn(field, "Gamma");
    keyDown(field, "Enter");
    expect(onRename).toHaveBeenCalledWith("a", "Gamma");
    expect(row("a").textContent).toContain("Gamma");
    expect(document.activeElement).toBe(row("a"));
  });

  it("cancels the rename with Escape, keeping the name", () => {
    const onRename = vi.fn();
    render(<List initial={ITEMS} onRename={onRename} />);
    pressOnRow(row("b"), "F2");
    const field = renameField()!;
    typeIn(field, "Other");
    keyDown(field, "Escape");
    expect(onRename).not.toHaveBeenCalled();
    expect(renameField()).toBeNull();
    expect(document.activeElement).toBe(row("b"));
  });

  it("refuses an empty name", () => {
    render(<List initial={ITEMS} />);
    pressOnRow(row("a"), "F2");
    const field = renameField()!;
    typeIn(field, "  ");
    keyDown(field, "Enter");
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Enter a name.");
  });

  it("starts the same rename from the menu's Rename, once the menu has closed", async () => {
    render(<List initial={ITEMS} />);
    for (const open of [() => rightClick(row("a")), () => openMoreMenu(row("a"))]) {
      open();
      chooseMenuItem("rename-a");
      await flushAsync();
      const field = renameField();
      expect(field?.getAttribute("aria-label")).toBe("Rename Alpha");
      expect(document.activeElement).toBe(field);
      keyDown(field!, "Escape");
    }
  });

  it("keeps typing in the field away from the list's keys", () => {
    const onDelete = vi.fn();
    const onEdit = vi.fn();
    render(<List initial={ITEMS} onDelete={onDelete} onEdit={onEdit} />);
    pressOnRow(row("a"), "F2");
    const field = renameField()!;
    keyDown(field, "Backspace");
    keyDown(field, "b");
    expect(onDelete).not.toHaveBeenCalled();
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("portals its menus and their submenus into a given container (#9353)", async () => {
    const host = document.createElement("div");
    host.setAttribute("data-testid", "portal-host");
    document.body.appendChild(host);
    const items = (
      <>
        <MenuItem onSelect={() => {}}>Run</MenuItem>
        <MenuSub>
          <MenuSubTrigger data-testid="sub-trigger">More</MenuSubTrigger>
          <MenuSubContent data-testid="sub-menu">
            <MenuItem onSelect={() => {}}>Nested</MenuItem>
          </MenuSubContent>
        </MenuSub>
      </>
    );
    render(
      <RowMenu items={items} label="More actions for Alpha" container={host}>
        {(more) => (
          <div data-testid="plain-row" tabIndex={0}>
            Alpha{more}
          </div>
        )}
      </RowMenu>
    );
    const plain = document.querySelector<HTMLElement>('[data-testid="plain-row"]')!;
    for (const open of [() => openMoreMenu(plain), () => rightClick(plain)]) {
      open();
      await flushAsync();
      const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
      expect(host.contains(menu)).toBe(true);
      const trigger = document.querySelector<HTMLElement>('[data-testid="sub-trigger"]')!;
      act(() => {
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      });
      await flushAsync();
      expect(host.contains(document.querySelector('[data-testid="sub-menu"]'))).toBe(true);
      closeMenus();
      await flushAsync();
    }
  });
});
