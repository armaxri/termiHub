import { createContext, useCallback, useContext, useMemo, useState } from "react";
import {
  pointerWithin,
  useDndMonitor,
  useDraggable,
  useDroppable,
  type CollisionDetection,
} from "@dnd-kit/core";
import { dropTargetClassName } from "@/hooks/useListReorder";
import type { FileEntry } from "@/types/connection";

/**
 * Drag and drop of file-list rows (#7911): one implementation for the File
 * browser and the Transfer panes. Pointer-driven dnd-kit is used (as for the
 * connection tree and tabs) rather than HTML5 drag events, because Tauri's
 * native OS-file drop handler swallows HTML5 drag events on some platforms —
 * OS→app uploads keep using `useOsFileDrop`.
 *
 * Rows never read `useDndContext()`, whose value changes on every pointer move
 * and so re-rendered every row (#6585): the drag being made reaches them
 * through {@link FileDragSourceProvider}, which changes only when a drag starts
 * or ends.
 */

/** Drag payload: the entries a row drag carries (the whole selection when the row is selected). */
export interface FileDragData {
  type: "file-entries";
  entries: FileEntry[];
  /** The list the drag started in (a Transfer pane's side); absent in the File browser. */
  origin?: string;
}

/** Drop payload: the folder a drop lands in (a folder row, a breadcrumb or a pane). */
export interface FileDropData {
  type: "file-dest";
  destDir: string;
  /** The folder row's entry, when the target is a row (carries `writable`). */
  destEntry?: FileEntry;
  /** The list the target belongs to (a Transfer pane's side). */
  origin?: string;
}

/** Narrow an unknown dnd-kit `data.current` to a {@link FileDragData}. */
export function asFileDragData(data: unknown): FileDragData | null {
  const d = data as Partial<FileDragData> | null | undefined;
  return d && d.type === "file-entries" && Array.isArray(d.entries) ? (d as FileDragData) : null;
}

/** Narrow an unknown dnd-kit `data.current` to a {@link FileDropData}. */
export function asFileDropData(data: unknown): FileDropData | null {
  const d = data as Partial<FileDropData> | null | undefined;
  return d && d.type === "file-dest" && typeof d.destDir === "string" ? (d as FileDropData) : null;
}

/** Drop-target highlight state for a folder while a drag hovers it. */
export type FileDropHighlight = "valid" | "invalid" | null;

/**
 * Whether `drag` may land on `drop`: `valid` and `invalid` show as the
 * target's highlight; `null` means the target takes no part in this drag (a
 * Transfer pane's own rows during a drag that started in it).
 */
export type FileDropJudge = (drag: FileDragData, drop: FileDropData) => FileDropHighlight;

/**
 * The shared move-into look of a file drop target (#7993): a folder row or
 * breadcrumb draws the same `ui/row.css` look as a connection tree folder.
 */
export function fileDropClassName(highlight: FileDropHighlight): string {
  return dropTargetClassName({ over: highlight === "valid", refused: highlight === "invalid" });
}

const acceptEverything: FileDropJudge = () => "valid";

interface FileDragSource {
  drag: FileDragData | null;
  judge: FileDropJudge;
  /** Why no drop may land right now (the session's link is down, #8997), or `null`. */
  blocked: string | null;
}

const FileDragSourceContext = createContext<FileDragSource>({
  drag: null,
  judge: acceptEverything,
  blocked: null,
});

/**
 * Tracks the file drag in the enclosing `DndContext` for the rows and drop
 * targets below, and says where it may land (`judge`). While `blocked` holds
 * a reason (changes are unavailable, #8997), every target the judge would
 * take draws the refused look instead, for row drags and OS drags alike.
 * Render it inside the `DndContext`.
 */
export function FileDragSourceProvider({
  judge,
  blocked = null,
  children,
}: {
  judge: FileDropJudge;
  blocked?: string | null;
  children: React.ReactNode;
}) {
  const [drag, setDrag] = useState<FileDragData | null>(null);
  useDndMonitor({
    onDragStart: (event) => setDrag(asFileDragData(event.active.data.current)),
    onDragEnd: () => setDrag(null),
    onDragCancel: () => setDrag(null),
  });
  return (
    <FileDragSourceContext.Provider value={{ drag, judge, blocked }}>
      {children}
    </FileDragSourceContext.Provider>
  );
}

/**
 * The folder an OS file drag (from Finder or Explorer) hovers (#8932), or
 * `null`. OS drops are not dnd-kit drags (`useOsFileDrop`), so the list that
 * hit-tests them with {@link fileDropDirAt} hands the folder down here, and
 * that folder's drop target draws the same move-into look.
 */
const OsDropDirContext = createContext<{ dir: string | null; refused: boolean | null }>({
  dir: null,
  refused: null,
});

/**
 * Hands the folder an OS file drag hovers to the drop targets below.
 * `refused`: whether this list refuses OS drops now (its own link is down,
 * #8999); unset, it refuses them while row drags are refused.
 */
export function OsFileDropTargetProvider({
  dir,
  refused,
  children,
}: {
  dir: string | null;
  refused?: boolean;
  children: React.ReactNode;
}) {
  const value = useMemo(() => ({ dir, refused: refused ?? null }), [dir, refused]);
  return <OsDropDirContext.Provider value={value}>{children}</OsDropDirContext.Provider>;
}

/** The attribute every enabled drop target carries: the folder it lands in. */
const DROP_DIR_ATTRIBUTE = "data-file-drop-dir";

/**
 * The folder of the drop target (a folder row, a path breadcrumb) under the
 * point (`x`, `y`, CSS pixels) inside `container`, or `null` (#8932): where an
 * OS file drop there lands. A target with an empty box (scrolled out of the
 * virtual list, hidden) is never hit.
 */
export function fileDropDirAt(container: HTMLElement | null, x: number, y: number): string | null {
  if (!container) return null;
  for (const el of container.querySelectorAll<HTMLElement>(`[${DROP_DIR_ATTRIBUTE}]`)) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
      return el.getAttribute(DROP_DIR_ATTRIBUTE);
    }
  }
  return null;
}

/**
 * Register a folder as a drop target and report whether the hovering drag could
 * land there. A target the judge leaves out of the current drag is disabled, so
 * it never takes the drop from the target around it. An OS file drag over the
 * target shows the same look (a read-only folder refuses it).
 */
export function useFileDropTarget(
  id: string,
  data: FileDropData,
  disabled = false
): { setNodeRef: (el: HTMLElement | null) => void; highlight: FileDropHighlight } {
  const { drag, judge, blocked } = useContext(FileDragSourceContext);
  const { dir: osDropDir, refused: osRefused } = useContext(OsDropDirContext);
  const judged = drag ? judge(drag, data) : null;
  // Changes unavailable (#8997): a target that would take the drop refuses it.
  const verdict: FileDropHighlight = judged === "valid" && blocked ? "invalid" : judged;
  const { setNodeRef: setDroppableRef, isOver } = useDroppable({
    id,
    data,
    disabled: disabled || (drag !== null && verdict === null),
  });
  const destDir = data.destDir;
  const setNodeRef = useCallback(
    (el: HTMLElement | null) => {
      setDroppableRef(el);
      if (!el) return;
      if (disabled) el.removeAttribute(DROP_DIR_ATTRIBUTE);
      else el.setAttribute(DROP_DIR_ATTRIBUTE, destDir);
    },
    [setDroppableRef, disabled, destDir]
  );
  const osHighlight: FileDropHighlight =
    !disabled && osDropDir !== null && osDropDir === destDir
      ? (osRefused ?? !!blocked) || data.destEntry?.writable === false
        ? "invalid"
        : "valid"
      : null;
  return { setNodeRef, highlight: isOver ? verdict : osHighlight };
}

/** What {@link useFileRowDnd} gives a row. */
export interface FileRowDnd {
  /** One merged ref for the row element: drag source and, for a folder, drop target. */
  setNodeRef: (el: HTMLElement | null) => void;
  /** The pointer listeners to spread on the row. */
  listeners: ReturnType<typeof useDraggable>["listeners"];
  isDragging: boolean;
  highlight: FileDropHighlight;
}

/**
 * Wire one file-list row for drag and drop: every row is a drag source
 * carrying `dragEntries`, and a folder row is also a drop target. `origin`
 * names the list (a Transfer pane's side). A disabled row (a name that is not
 * valid UTF-8, #7735) neither drags nor takes drops.
 */
export function useFileRowDnd(
  entry: FileEntry,
  dragEntries: FileEntry[],
  { origin, disabled = false, address = entry.path }: FileRowDndOptions = {}
): FileRowDnd {
  const prefix = origin ? `${origin}:` : "";
  const {
    setNodeRef: setDragRef,
    listeners,
    isDragging,
  } = useDraggable({
    id: `${prefix}file:${address}`,
    data: { type: "file-entries", entries: dragEntries, origin } satisfies FileDragData,
    disabled,
  });
  const { setNodeRef: setDropRef, highlight } = useFileDropTarget(
    `${prefix}dir:${address}`,
    { type: "file-dest", destDir: entry.path, destEntry: entry, origin },
    disabled || !entry.isDirectory
  );
  const setNodeRef = useCallback(
    (el: HTMLElement | null) => {
      setDragRef(el);
      setDropRef(el);
    },
    [setDragRef, setDropRef]
  );
  return { setNodeRef, listeners, isDragging, highlight };
}

/** Options of {@link useFileRowDnd}. */
export interface FileRowDndOptions {
  /** The list the row belongs to (a Transfer pane's side). */
  origin?: string;
  /** Neither drag nor drop (a name that is not valid UTF-8, #7735). */
  disabled?: boolean;
  /** The row's unique address (two names can share a lossy path, #7824). */
  address?: string;
}

/**
 * Pointer-within collision detection that prefers a folder row over a target
 * around it (#6643): a Transfer pane and its folder row both contain the
 * pointer, and the drop must land in the folder the pointer is on.
 */
export const fileListCollisionDetection: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const isFolderRow = (id: string | number) =>
    !!asFileDropData(args.droppableContainers.find((c) => c.id === id)?.data.current)?.destEntry;
  const folder = hits.find((h) => isFolderRow(h.id));
  return folder ? [folder, ...hits.filter((h) => h !== folder)] : hits;
};
