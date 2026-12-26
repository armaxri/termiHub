import { useCallback, useEffect, useRef, useState } from "react";
import type { FileEntry } from "@/types/connection";
import { frontendLog } from "@/utils/frontendLog";
import type { FileDropData } from "./fileListDnd";
import { fileDropTargetName, type FileDragChipTarget } from "./FileDragChip";
import {
  planTerminalFileDrop,
  terminalFileDropTargetAt,
  type FileRowHost,
  type TerminalDropPlan,
  type TerminalFileDropTarget,
} from "./fileTerminalDrop";

/** A file-row drag in progress: its rows and the host their files are on. */
export interface FileDragInProgress {
  entries: FileEntry[];
  host: FileRowHost | null;
}

interface TerminalHover {
  target: TerminalFileDropTarget;
  plan: TerminalDropPlan;
}

/** What {@link useFileDragTarget} gives a file-drag provider. */
export interface FileDragTarget {
  /** The folder target under the pointer (from dnd-kit's `onDragOver`). */
  drop: FileDropData | null;
  setDrop: (drop: FileDropData | null) => void;
  /**
   * What the chip says the release does: the folder (or `refusal` of it), a
   * terminal pane under the pointer, or nothing.
   */
  chipTarget: (refusal: string | null) => FileDragChipTarget;
  /**
   * At release with no folder under the pointer: type the rows' paths into
   * the terminal pane there, if it takes them. True when a terminal pane was
   * under the pointer (whether it took the drop or refused it).
   */
  releaseOnTerminal: () => boolean;
}

/**
 * The drop target of a file-row drag, shared by the File browser and the
 * Transfer panes (#8932): the folder dnd-kit reports under the pointer, else
 * the terminal pane whose box holds the pointer (terminal panes are in other
 * `DndContext`s, so they are hit-tested here). The hovered pane shows its drop
 * look while the drag is over it.
 */
export function useFileDragTarget(drag: FileDragInProgress | null): FileDragTarget {
  const [drop, setDrop] = useState<FileDropData | null>(null);
  const [terminal, setTerminal] = useState<TerminalHover | null>(null);
  const terminalRef = useRef<TerminalHover | null>(null);

  const showTerminal = useCallback((next: TerminalHover | null) => {
    const prev = terminalRef.current;
    if (prev?.target === next?.target && prev?.plan.kind === next?.plan.kind) return;
    prev?.target.setRowDragOver?.(null);
    next?.target.setRowDragOver?.(next.plan.kind === "ok" ? "valid" : "invalid");
    terminalRef.current = next;
    setTerminal(next);
  }, []);

  useEffect(() => {
    if (!drag) {
      setDrop(null);
      showTerminal(null);
      return;
    }
    const onMove = (e: PointerEvent) => {
      const target = terminalFileDropTargetAt(e.clientX, e.clientY);
      showTerminal(
        target ? { target, plan: planTerminalFileDrop(drag.entries, drag.host, target) } : null
      );
    };
    window.addEventListener("pointermove", onMove);
    return () => {
      window.removeEventListener("pointermove", onMove);
      showTerminal(null);
    };
  }, [drag, showTerminal]);

  const chipTarget = useCallback(
    (refusal: string | null): FileDragChipTarget => {
      if (drop) {
        return refusal
          ? { kind: "refused", hint: refusal }
          : { kind: "folder", name: fileDropTargetName(drop) };
      }
      if (terminal) {
        return terminal.plan.kind === "ok"
          ? { kind: "terminal", name: terminal.target.title }
          : { kind: "refused", hint: terminal.plan.hint };
      }
      return { kind: "none" };
    },
    [drop, terminal]
  );

  const releaseOnTerminal = useCallback((): boolean => {
    const hover = terminalRef.current;
    if (!hover) return false;
    if (hover.plan.kind === "ok") {
      frontendLog("file_drag", `typing dropped row paths into "${hover.target.title}"`);
      void hover.target.insert(hover.plan.text);
    }
    return true;
  }, []);

  return { drop, setDrop, chipTarget, releaseOnTerminal };
}
