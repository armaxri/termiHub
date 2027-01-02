import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";

import { CompareDialog, releaseDiffModels } from "./CompareDialog";

// Closing the compare view must not dispose a text model the diff widget still
// shows (#8782): Monaco reports that as "TextModel got disposed before
// DiffEditorWidget model got reset" and rejects the pending diff with "no diff
// result available". The dialog resets the widget first, then disposes.

/** What the mocked diff editor saw, and the order of the teardown calls. */
const seen: { props?: Record<string, unknown>; calls: string[] } = { calls: [] };

function fakeDiffEditor() {
  const model = (side: string) => ({ dispose: vi.fn(() => seen.calls.push(`dispose ${side}`)) });
  const models = { original: model("original"), modified: model("modified") };
  return {
    models,
    getModel: vi.fn(() => models),
    setModel: vi.fn((value: unknown) => seen.calls.push(`setModel ${String(value)}`)),
  };
}

vi.mock("@monaco-editor/react", () => ({
  DiffEditor: (props: Record<string, unknown> & { onMount?: (editor: unknown) => void }) => {
    seen.props = props;
    React.useEffect(() => {
      props.onMount?.(fakeDiffEditor());
      // The wrapper's own unmount must leave the kept models alone.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return React.createElement("div", { "data-testid": "mock-diff" });
  },
}));

/** The width the dialog measures for the diff; null = no layout (jsdom). */
const measured: { width: number | null } = { width: null };

vi.mock("@/hooks/useElementWidth", () => ({
  useElementWidth: () => [() => undefined, measured.width],
}));

let container: HTMLDivElement;
let root: Root;

function renderDialog(open: boolean) {
  act(() =>
    root.render(
      withTooltip(
        <CompareDialog
          open={open}
          fileName="notes.txt"
          location={{ on: "on disk", from: "disk" }}
          theirs="theirs"
          yours="yours"
          theme="vs-dark"
          onReload={vi.fn()}
          onKeep={vi.fn()}
          onClose={vi.fn()}
        />
      )
    )
  );
}

describe("CompareDialog releases the diff models safely (#8782)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    seen.calls = [];
    delete seen.props;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("keeps the models from the wrapper's own dispose", () => {
    renderDialog(true);
    expect(seen.props).toMatchObject({
      keepCurrentOriginalModel: true,
      keepCurrentModifiedModel: true,
    });
  });

  it("resets the widget before disposing both models when the dialog closes", () => {
    renderDialog(true);
    expect(seen.calls).toEqual([]);
    renderDialog(false);
    expect(seen.calls).toEqual(["setModel null", "dispose original", "dispose modified"]);
  });

  it("still disposes the models when the widget is already gone", () => {
    const editor = fakeDiffEditor();
    editor.setModel.mockImplementation(() => {
      throw new Error("disposed");
    });
    releaseDiffModels({
      editor: editor as never,
      models: editor.models as never,
    });
    expect(editor.models.original.dispose).toHaveBeenCalledTimes(1);
    expect(editor.models.modified.dispose).toHaveBeenCalledTimes(1);
  });

  it("does nothing before the diff editor mounted", () => {
    expect(() => releaseDiffModels(null)).not.toThrow();
  });
});

describe("CompareDialog's labels follow the diff layout (#10120)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    seen.calls = [];
    delete seen.props;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    measured.width = null;
  });

  const dialog = () => document.querySelector('[data-testid="file-editor-compare-dialog"]')!;
  const labels = () =>
    Array.from(dialog().querySelectorAll(".file-editor__compare-labels > span")).map(
      (el) => el.textContent
    );
  const options = () => seen.props?.options as Record<string, unknown>;

  it("shows two columns, theirs on the left, when the window is wide", () => {
    measured.width = 1200;
    renderDialog(true);
    expect(options()).toMatchObject({ renderSideBySide: true });
    expect(labels()).toEqual(["Version on disk", "Your text"]);
    expect(dialog().textContent).toContain("on the left");
  });

  it("keeps the two columns before any layout is measured", () => {
    renderDialog(true);
    expect(options()).toMatchObject({ renderSideBySide: true });
    expect(labels()).toHaveLength(2);
  });

  it("switches to one column with inline wording at the minimum window", () => {
    measured.width = 760;
    renderDialog(true);
    expect(options()).toMatchObject({ renderSideBySide: false });
    expect(labels()).toHaveLength(1);
    const text = dialog().textContent ?? "";
    expect(text).not.toMatch(/left|right/i);
    expect(text).toContain("Removed lines are the version on disk");
    expect(text).toContain("added lines are your text");
  });

  it("decides the layout itself, so Monaco never goes inline on its own", () => {
    measured.width = 1200;
    renderDialog(true);
    expect(options()).toMatchObject({ useInlineViewWhenSpaceIsLimited: false });
  });
});
