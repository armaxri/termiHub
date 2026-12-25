/**
 * The one drag-and-drop setup (#8589): the keyboard-drag instructions only
 * come with the keyboard sensor, a pointer-only context names its real
 * keyboard route, and the announcements speak names, never ids.
 */
import { describe, it, expect, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndContext, KeyboardSensor, useDraggable } from "@dnd-kit/core";
import {
  DND_KEYBOARD_DRAG_INSTRUCTIONS,
  DND_KEYBOARD_ROUTE,
  dndAnnouncements,
  dndItemName,
  useDndSetup,
  type DndItem,
  type DndSetup,
  type DndSetupOptions,
} from "./dndSetup";
import { pointerDragAttributes } from "./dragAttributes";
import { ReleaseScopedPointerSensor } from "@/utils/releaseScopedPointerSensor";
import { accessibleDescription } from "@/test/dragDescription";

const item = (id: string, data?: Record<string, unknown>): DndItem => ({
  id,
  data: { current: data },
});

const KEYBOARD = {};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

/** Render a context set up with `options` around one draggable row; return the setup and the row. */
function renderSetup(options: DndSetupOptions): { setup: DndSetup; row: HTMLElement } {
  let setup: DndSetup | null = null;
  function Row() {
    const { attributes, setNodeRef } = useDraggable({ id: "r1" });
    return <button ref={setNodeRef} {...pointerDragAttributes(attributes)} data-testid="row" />;
  }
  function Harness() {
    const dnd = useDndSetup(options);
    setup = dnd;
    return (
      <DndContext {...dnd}>
        <Row />
      </DndContext>
    );
  }
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<Harness />));
  return { setup: setup!, row: container.querySelector<HTMLElement>('[data-testid="row"]')! };
}

describe("useDndSetup (#8589)", () => {
  it("a pointer-only context registers no keyboard sensor and names its keyboard route", () => {
    const { setup, row } = renderSetup({ keyboardRoute: DND_KEYBOARD_ROUTE.menu });
    expect(setup.sensors.map((s) => s.sensor)).toEqual([ReleaseScopedPointerSensor]);
    expect(setup.accessibility.screenReaderInstructions?.draggable).toBe(DND_KEYBOARD_ROUTE.menu);
    expect(accessibleDescription(row)).toBe(DND_KEYBOARD_ROUTE.menu);
    expect(accessibleDescription(row)).not.toMatch(/space/i);
    // The row keeps its own role description.
    expect(row.getAttribute("aria-roledescription")).toBeNull();
  });

  it("gives the keyboard-drag instructions only together with the keyboard sensor", () => {
    const { setup, row } = renderSetup({ keyboard: KEYBOARD });
    expect(setup.sensors.map((s) => s.sensor)).toEqual([
      ReleaseScopedPointerSensor,
      KeyboardSensor,
    ]);
    expect(accessibleDescription(row)).toBe(DND_KEYBOARD_DRAG_INSTRUCTIONS);
  });

  it("puts the description and live region in the body, outside the list", () => {
    const { row } = renderSetup({ keyboardRoute: DND_KEYBOARD_ROUTE.menu });
    const description = document.getElementById(row.getAttribute("aria-describedby")!)!;
    expect(description.parentElement).toBe(document.body);
    expect(container!.contains(description)).toBe(false);
  });
});

describe("dndItemName", () => {
  it("reads the names the app's drag data carries", () => {
    expect(dndItemName(item("c1", { connection: { name: "Build Box" } }))).toBe("Build Box");
    expect(dndItemName(item("d1", { definition: { name: "Pi" } }))).toBe("Pi");
    expect(dndItemName(item("f1", { folder: { name: "Work" } }))).toBe("Work");
    expect(dndItemName(item("x", { name: "Plain" }))).toBe("Plain");
    expect(dndItemName(item("t", { title: "web-01" }))).toBe("web-01");
    expect(dndItemName(item("01HZ", { type: "tab" }))).toBeUndefined();
    expect(dndItemName(item("01HZ"))).toBeUndefined();
  });
});

describe("dndAnnouncements", () => {
  const nameOf = (i: DndItem) => (i.id === "a" ? "Alpha" : undefined);
  const active = item("a");
  const over = item("b", { name: "Beta" });

  it("speaks names, never ids, and stays quiet between pick-up and drop for a pointer drag", () => {
    const say = dndAnnouncements(nameOf, false);
    expect(say.onDragStart({ active: active as never })).toBe("Picked up Alpha.");
    expect(say.onDragOver({ active: active as never, over: over as never })).toBeUndefined();
    expect(say.onDragEnd({ active: active as never, over: over as never })).toBe("Dropped Alpha.");
    expect(say.onDragCancel({ active: active as never, over: null })).toBe(
      "Cancelled dragging Alpha."
    );
    const unnamed = item("01HZXK");
    expect(say.onDragStart({ active: unnamed as never })).toBe("Picked up the item.");
  });

  it("says the drop target while a keyboard drag moves", () => {
    const say = dndAnnouncements(nameOf, true);
    expect(say.onDragOver({ active: active as never, over: over as never })).toBe(
      "Alpha is over Beta."
    );
    expect(say.onDragOver({ active: active as never, over: null })).toBe(
      "Alpha is not over a drop place."
    );
  });
});

describe("pointerDragAttributes", () => {
  const attributes = {
    role: "button",
    tabIndex: 0,
    "aria-disabled": false,
    "aria-pressed": undefined,
    "aria-roledescription": "draggable",
    "aria-describedby": "DndDescribedBy-1",
  };

  it("drops the role description and keeps the rest, the same object every time", () => {
    const stripped = pointerDragAttributes(attributes);
    expect(stripped).not.toHaveProperty("aria-roledescription");
    expect(stripped["aria-describedby"]).toBe("DndDescribedBy-1");
    expect(pointerDragAttributes(attributes)).toBe(stripped);
    expect(attributes["aria-roledescription"]).toBe("draggable");
  });
});
