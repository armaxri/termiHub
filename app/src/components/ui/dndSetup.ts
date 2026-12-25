import { useMemo, useRef } from "react";
import {
  KeyboardSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DndContextProps,
  type KeyboardSensorOptions,
  type PointerSensorOptions,
  type SensorDescriptor,
  type SensorOptions,
  type UniqueIdentifier,
  type useDraggable,
} from "@dnd-kit/core";
import { ReleaseScopedPointerSensor } from "@/utils/releaseScopedPointerSensor";

/**
 * The one drag-and-drop setup of the app (#8589): every `DndContext` spreads
 * {@link useDndSetup}'s result, so its sensors and what a screen reader hears
 * come from one place and tell the truth.
 *
 * dnd-kit's defaults describe every draggable with "To pick up a draggable
 * item, press the space bar…", which is only true when the context registers
 * its `KeyboardSensor`. Most of the app's lists drag by pointer only, and there
 * Space connects a row or activates a tab. So a pointer-only context names the
 * real keyboard route instead ({@link DND_KEYBOARD_ROUTE}), the keyboard-drag
 * text is given only together with the keyboard sensor, and the drag
 * announcements use the item's name rather than its id.
 */

/** What a draggable's description says, by the way the item moves from the keyboard. */
export const DND_KEYBOARD_ROUTE = {
  /** A row or tab whose menu (Shift+F10) has its move items: "Move up", "Move to folder", … */
  menu: "To move it from the keyboard, open its menu with Shift+F10.",
  /** A file in the transfer view: F5 copies the selection to the other pane. */
  transferCopy: "To copy it to the other pane from the keyboard, press F5.",
  /** An automation step: the arrow keys on its handle move it. */
  stepArrows: "Press the Up or Down arrow key to move the step.",
} as const;

/** The description of a draggable in a context that registers the keyboard sensor. */
export const DND_KEYBOARD_DRAG_INSTRUCTIONS =
  "To pick it up, press Space. Use the arrow keys to move it, then press Space again to drop " +
  "it, or Escape to cancel.";

/** What the announcements call an item that has no known name. */
const UNNAMED = "the item";

/** A dragged item or drop target, as dnd-kit hands it to the announcements. */
export interface DndItem {
  id: UniqueIdentifier;
  data: { current?: Record<string, unknown> | undefined };
}

/** Read a string field of a record, or `undefined`. */
function nameField(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const name = (value as { name?: unknown }).name;
  return typeof name === "string" && name !== "" ? name : undefined;
}

/**
 * The display name of a dragged item from its drag data, as the app's lists
 * set it: `{ connection }`, `{ definition }`, `{ folder }`, `{ name }` or
 * `{ title }`. `undefined` when the data names nothing.
 */
export function dndItemName(item: DndItem): string | undefined {
  const data = item.data.current;
  if (!data) return undefined;
  const title = data.title;
  return (
    nameField(data.connection) ??
    nameField(data.definition) ??
    nameField(data.folder) ??
    nameField(data) ??
    (typeof title === "string" && title !== "" ? title : undefined)
  );
}

/**
 * The drag announcements of a context: names, never ids. With the keyboard
 * sensor the drop target is said as the item moves; a pointer drag stays quiet
 * between pick-up and drop, where the list says the result itself.
 */
export function dndAnnouncements(
  nameOf: (item: DndItem) => string | undefined,
  keyboard: boolean
): Announcements {
  const name = (item: DndItem) => nameOf(item) ?? dndItemName(item) ?? UNNAMED;
  return {
    onDragStart: ({ active }) => `Picked up ${name(active)}.`,
    onDragOver: ({ active, over }) => {
      if (!keyboard) return undefined;
      return over && over.id !== active.id
        ? `${name(active)} is over ${name(over)}.`
        : `${name(active)} is not over a drop place.`;
    },
    onDragEnd: ({ active }) => `Dropped ${name(active)}.`,
    onDragCancel: ({ active }) => `Cancelled dragging ${name(active)}.`,
  };
}

/** The pointer distance before a press becomes a drag when a context names none. */
const DEFAULT_POINTER_OPTIONS: PointerSensorOptions = { activationConstraint: { distance: 8 } };

interface DndSetupCommon {
  /**
   * The pointer sensor's options. Pass a module constant: dnd-kit memoises a
   * sensor on its options' identity, and a new sensor re-renders every row (#6623).
   */
  pointer?: PointerSensorOptions;
  /** The item's display name for the announcements; falls back to {@link dndItemName}. */
  nameOf?: (item: DndItem) => string | undefined;
  /** Announcements of the context's own (the file browser says move or copy). */
  announcements?: Announcements;
}

/** Options of {@link useDndSetup}. */
export type DndSetupOptions = DndSetupCommon &
  (
    | {
        /** Register dnd-kit's keyboard sensor (Space lifts, arrows move, Space drops). A module constant. */
        keyboard: KeyboardSensorOptions;
        keyboardRoute?: never;
      }
    | {
        keyboard?: undefined;
        /** The real keyboard way to move an item here, from {@link DND_KEYBOARD_ROUTE}. */
        keyboardRoute: string;
      }
  );

/** What {@link useDndSetup} gives a `DndContext`: spread it onto the context. */
export interface DndSetup {
  sensors: SensorDescriptor<SensorOptions>[];
  accessibility: NonNullable<DndContextProps["accessibility"]>;
}

/**
 * The sensors and screen-reader text of a `DndContext`: `<DndContext {...dnd}>`.
 * Pointer drags always; the keyboard sensor only when `keyboard` is given, and
 * then (only then) the keyboard-drag instructions.
 */
export function useDndSetup(options: DndSetupOptions): DndSetup {
  const pointer = useSensor(ReleaseScopedPointerSensor, options.pointer ?? DEFAULT_POINTER_OPTIONS);
  const keyboardSensor = useSensor(KeyboardSensor, options.keyboard);
  const hasKeyboard = options.keyboard !== undefined;
  const sensors = useSensors(pointer, hasKeyboard ? keyboardSensor : null);
  // The latest name lookup, so an inline `nameOf` does not rebuild the announcements.
  const nameOfRef = useRef(options.nameOf);
  nameOfRef.current = options.nameOf;
  const instructions = hasKeyboard ? DND_KEYBOARD_DRAG_INSTRUCTIONS : (options.keyboardRoute ?? "");
  const custom = options.announcements;
  const accessibility = useMemo(
    () => ({
      announcements: custom ?? dndAnnouncements((item) => nameOfRef.current?.(item), hasKeyboard),
      screenReaderInstructions: { draggable: instructions },
      // The description and live region go to the body: inside a list (a
      // role="tree" or "tablist") they would be children it may not have.
      container: typeof document === "undefined" ? undefined : document.body,
    }),
    [custom, hasKeyboard, instructions]
  );
  return { sensors, accessibility };
}

type DragAttributes = ReturnType<typeof useDraggable>["attributes"];

/** {@link pointerDragAttributes}' results, by dnd-kit's attributes object. */
const STRIPPED = new WeakMap<DragAttributes, DragAttributes>();

/**
 * A draggable's attributes in a pointer-only context: without dnd-kit's
 * `aria-roledescription` ("draggable" / "sortable"), so the row, tab or chip
 * keeps announcing its own role. The description (`aria-describedby`) stays:
 * it names the real keyboard route. Every `useDraggable` / `useSortable` of a
 * pointer-only list passes its attributes through here.
 */
export function pointerDragAttributes(attributes: DragAttributes): DragAttributes {
  // dnd-kit memoises the attributes object; so does this, so a memoised row
  // that takes them as a prop does not re-render on every parent render.
  const cached = STRIPPED.get(attributes);
  if (cached) return cached;
  const rest = { ...attributes } as Partial<DragAttributes>;
  delete rest["aria-roledescription"];
  const stripped = rest as DragAttributes;
  STRIPPED.set(attributes, stripped);
  return stripped;
}
