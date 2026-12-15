import { describe, expect, it } from "vitest";
import { supersedesQueuedInput } from "./remoteDesktopInputQueue";

const move = (x: number, buttons = 0, sessionId = "rd-1") => ({
  sessionId,
  event: { kind: "pointer" as const, x, y: 0, buttons },
});

describe("supersedesQueuedInput", () => {
  it("lets a pointer move replace a waiting move with the same buttons", () => {
    expect(supersedesQueuedInput(move(1), move(2))).toBe(true);
    expect(supersedesQueuedInput(move(1, 1), move(2, 1))).toBe(true);
  });

  it("keeps button changes, other sessions, keys, wheel steps and releases", () => {
    expect(supersedesQueuedInput(move(1, 0), move(2, 1))).toBe(false);
    expect(supersedesQueuedInput(move(1), move(2, 0, "rd-2"))).toBe(false);
    const key = { sessionId: "rd-1", event: { kind: "key" as const, code: "KeyA", pressed: true } };
    const wheel = {
      sessionId: "rd-1",
      event: { kind: "wheel" as const, x: 0, y: 0, deltaX: 0, deltaY: 1 },
    };
    const release = { sessionId: "rd-1" };
    expect(supersedesQueuedInput(key, move(2))).toBe(false);
    expect(supersedesQueuedInput(move(1), key)).toBe(false);
    expect(supersedesQueuedInput(wheel, wheel)).toBe(false);
    expect(supersedesQueuedInput(move(1), release)).toBe(false);
    expect(supersedesQueuedInput(release, move(1))).toBe(false);
  });
});
