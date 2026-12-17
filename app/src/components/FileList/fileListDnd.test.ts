/**
 * The one file list's drop collision (#6643, #7911): a folder row under the
 * pointer wins over the target around it (a Transfer pane), so a drop lands
 * in that folder.
 */
import { describe, it, expect } from "vitest";
import type { ClientRect, CollisionDetection, DroppableContainer } from "@dnd-kit/core";
import type { FileEntry } from "@/types/connection";
import {
  asFileDragData,
  asFileDropData,
  fileDropClassName,
  fileListCollisionDetection,
} from "./fileListDnd";

type Args = Parameters<CollisionDetection>[0];

function rect(left: number, top: number, width: number, height: number): ClientRect {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function container(id: string, data: object): DroppableContainer {
  return { id, data: { current: data } } as unknown as DroppableContainer;
}

const logs = { name: "logs", path: "/srv/app/logs", isDirectory: true } as FileEntry;

function detect(pointer: { x: number; y: number }) {
  const droppableContainers = [
    container("pane", { type: "file-dest", destDir: "/srv/app", origin: "remote" }),
    container("dir", { type: "file-dest", destDir: logs.path, destEntry: logs, origin: "remote" }),
  ];
  const droppableRects = new Map([
    ["pane", rect(0, 0, 400, 600)],
    ["dir", rect(0, 300, 400, 28)],
  ]);
  return fileListCollisionDetection({
    active: {},
    collisionRect: rect(pointer.x, pointer.y, 10, 10),
    droppableRects,
    droppableContainers,
    pointerCoordinates: pointer,
  } as unknown as Args).map((c) => c.id);
}

describe("fileListCollisionDetection", () => {
  it("puts the folder row first when the pointer is on it", () => {
    expect(detect({ x: 390, y: 310 })).toEqual(["dir", "pane"]);
  });

  it("falls back to the target around it elsewhere", () => {
    expect(detect({ x: 200, y: 100 })).toEqual(["pane"]);
  });

  it("finds nothing outside the targets", () => {
    expect(detect({ x: 500, y: 100 })).toEqual([]);
  });
});

describe("file drag payloads", () => {
  it("recognises a row drag and a folder drop, and nothing else", () => {
    expect(asFileDragData({ type: "file-entries", entries: [logs], origin: "local" })).toEqual({
      type: "file-entries",
      entries: [logs],
      origin: "local",
    });
    expect(asFileDragData({ type: "connection" })).toBeNull();
    expect(asFileDropData({ type: "file-dest", destDir: "/srv" })?.destDir).toBe("/srv");
    expect(asFileDropData({ side: "remote" })).toBeNull();
  });
});

describe("the file drop look is the shared move-into look (#7993)", () => {
  it("maps a drop verdict onto the ui-row drop modifiers", () => {
    expect(fileDropClassName("valid")).toBe("ui-row--drop-over");
    expect(fileDropClassName("invalid")).toBe("ui-row--drop-refused");
    expect(fileDropClassName(null)).toBe("");
  });
});
