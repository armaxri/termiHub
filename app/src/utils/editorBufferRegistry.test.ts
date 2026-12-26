import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  clearEditorBuffers,
  forgetTabBuffers,
  handBackEditorBuffer,
  hasEditorBuffer,
  hasFormDraftProvider,
  peekCarriedFormDraft,
  readEditorBuffer,
  readFormDraft,
  registerEditorBuffer,
  registerFormDraft,
  stashCarriedBuffer,
  stashCarriedFormDraft,
  takeCarriedBuffer,
} from "./editorBufferRegistry";

const snapshot = (content: string) => ({
  content,
  filePath: "/a.txt",
  scratch: false,
  dirty: true,
});

beforeEach(() => clearEditorBuffers());

describe("editorBufferRegistry — two editors of one tab (#9227)", () => {
  it("answers from the editor mounted last and keeps the other when it leaves", () => {
    const offPanel = registerEditorBuffer("t", () => snapshot("panel"));
    const offZoom = registerEditorBuffer("t", () => snapshot("zoom"));
    expect(readEditorBuffer("t")?.content).toBe("zoom");

    offZoom();
    expect(hasEditorBuffer("t")).toBe(true);
    expect(readEditorBuffer("t")?.content).toBe("panel");

    offPanel();
    expect(hasEditorBuffer("t")).toBe(false);
    expect(readEditorBuffer("t")).toBeNull();
  });

  it("hands a leaving editor's buffer to the remaining one", () => {
    const receive = vi.fn();
    registerEditorBuffer("t", () => snapshot("panel"), receive);
    expect(handBackEditorBuffer("t", { content: "zoomed", savedContent: "saved" })).toBe(true);
    expect(receive).toHaveBeenCalledWith({ content: "zoomed", savedContent: "saved" });
    expect(handBackEditorBuffer("other", { content: "x", savedContent: null })).toBe(false);
  });

  it("keeps both form draft providers the same way", () => {
    const offPanel = registerFormDraft("t", () => ({ kind: "tunnel-editor", values: { n: 1 } }));
    const offZoom = registerFormDraft("t", () => ({ kind: "tunnel-editor", values: { n: 2 } }));
    expect(readFormDraft("t")?.values).toEqual({ n: 2 });
    offZoom();
    expect(hasFormDraftProvider("t")).toBe(true);
    expect(readFormDraft("t")?.values).toEqual({ n: 1 });
    offPanel();
    expect(hasFormDraftProvider("t")).toBe(false);
  });
});

describe("editorBufferRegistry — forgetTabBuffers (#9227)", () => {
  it("drops the tab's stashed buffer and draft, and only the tab's", () => {
    stashCarriedBuffer("t", "text");
    stashCarriedFormDraft("t", { kind: "tunnel-editor", values: { n: 1 } });
    stashCarriedBuffer("u", "other");

    forgetTabBuffers("t");

    expect(takeCarriedBuffer("t")).toBeNull();
    expect(peekCarriedFormDraft("t", "tunnel-editor")).toBeNull();
    expect(takeCarriedBuffer("u")).toBe("other");
  });
});
