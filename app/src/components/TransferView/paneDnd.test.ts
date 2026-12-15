/**
 * The transfer view's collision detection (#6643): a folder row under the
 * pointer wins over the pane around it, so a drop lands in that folder.
 */
import { describe, it, expect } from "vitest";
import type { ClientRect, CollisionDetection, DroppableContainer } from "@dnd-kit/core";
import { paneCollisionDetection } from "./paneDnd";

type Args = Parameters<CollisionDetection>[0];

function rect(left: number, top: number, width: number, height: number): ClientRect {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function container(id: string, data: object): DroppableContainer {
  return { id, data: { current: data } } as unknown as DroppableContainer;
}

function detect(pointer: { x: number; y: number }) {
  const droppableContainers = [
    container("pane", { side: "remote" }),
    container("dir", { side: "remote", destDir: "/srv/app/logs" }),
  ];
  const droppableRects = new Map([
    ["pane", rect(0, 0, 400, 600)],
    ["dir", rect(0, 300, 400, 26)],
  ]);
  return paneCollisionDetection({
    active: {},
    collisionRect: rect(pointer.x, pointer.y, 10, 10),
    droppableRects,
    droppableContainers,
    pointerCoordinates: pointer,
  } as unknown as Args).map((c) => c.id);
}

describe("paneCollisionDetection", () => {
  it("puts the folder row first when the pointer is on it", () => {
    expect(detect({ x: 390, y: 310 })).toEqual(["dir", "pane"]);
  });

  it("falls back to the pane elsewhere", () => {
    expect(detect({ x: 200, y: 100 })).toEqual(["pane"]);
  });

  it("finds nothing outside the pane", () => {
    expect(detect({ x: 500, y: 100 })).toEqual([]);
  });
});
