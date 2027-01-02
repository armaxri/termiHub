import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { offReasonOf } from "@/test/offReason";
import { EditorToolbar, saveDisabledReason, type EditorToolbarProps } from "./EditorToolbar";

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
});

const BASE: EditorToolbarProps = {
  remote: true,
  link: "up",
  host: "build.example.com",
  path: "/etc/nginx/nginx.conf",
  fileName: "nginx.conf",
  readOnlyFile: false,
  ftp: false,
  elevated: false,
  unsavedScratch: false,
  execCapable: true,
  dirty: true,
  readOnly: null,
  encodingReadOnly: false,
  fileGone: false,
  changedOn: null,
  canSaveCopy: true,
  onSaveCopy: () => {},
  onSave: () => undefined,
};

function render(overrides: Partial<EditorToolbarProps> = {}): void {
  act(() => root.render(withTooltip(<EditorToolbar {...BASE} {...overrides} />)));
}

const byId = (testId: string) => container.querySelector(`[data-testid="${testId}"]`);

describe("EditorToolbar (#10115)", () => {
  it("offers Save and Save a copy… for a writable file", () => {
    render();
    expect(byId("file-editor-save")?.getAttribute("aria-disabled")).not.toBe("true");
    expect(byId("file-editor-save-copy")?.textContent).toContain("Save a copy…");
    expect(byId("file-editor-save-with-sudo")).toBeNull();
  });

  it("swaps Save for Save with sudo… on the sudo route, keeping Save a copy…", () => {
    render({ readOnlyFile: true, readOnly: "sudo" });
    expect(byId("file-editor-save")).toBeNull();
    expect(byId("file-editor-save-with-sudo")?.textContent).toContain("Save with sudo…");
    expect(byId("file-editor-save-copy")).not.toBeNull();
    expect(byId("file-editor-readonly-badge")).not.toBeNull();
  });

  it.each([
    ["reconnecting", "Save waits until the connection is back"],
    ["ended", "Save is unavailable: the connection was lost"],
  ] as const)(
    "greys Save with sudo… with Save's reason while the link is %s (#10119)",
    (link, reason) => {
      render({ readOnlyFile: true, readOnly: "sudo", link });
      const sudo = byId("file-editor-save-with-sudo");
      expect(sudo?.getAttribute("aria-disabled")).toBe("true");
      expect(offReasonOf(sudo as HTMLElement)).toBe(reason);
    }
  );

  it("keeps Save with sudo… plainly off, with no reason, for an unchanged buffer", () => {
    render({ readOnlyFile: true, readOnly: "sudo", dirty: false });
    const sudo = byId("file-editor-save-with-sudo") as HTMLButtonElement;
    expect(sudo.disabled).toBe(true);
    expect(offReasonOf(sudo)).toBeNull();
  });

  it("greys Save with the reason on the copy route", () => {
    render({ readOnlyFile: true, readOnly: "copy" });
    const save = byId("file-editor-save");
    expect(save?.getAttribute("aria-disabled")).toBe("true");
    expect(container.textContent).toContain("This file is read-only — use “Save a copy…”");
    expect(byId("file-editor-save-copy")).not.toBeNull();
  });

  it("shows the Remote and link badges only for a remote file", () => {
    render({ remote: false });
    expect(byId("file-editor-remote-badge")).toBeNull();
    render();
    expect(byId("file-editor-remote-badge")).not.toBeNull();
  });

  it("labels an unsaved scratch Save as… and offers no copy", () => {
    render({ unsavedScratch: true, canSaveCopy: false, remote: false });
    expect(byId("file-editor-save")?.textContent).toContain("Save as…");
    expect(byId("file-editor-scratch-badge")).not.toBeNull();
    expect(byId("file-editor-save-copy")).toBeNull();
  });
});

describe("saveDisabledReason", () => {
  const facts = { remote: true, link: "up", encodingReadOnly: false, readOnly: null } as const;

  it("is null when only an unchanged buffer keeps Save off", () => {
    expect(saveDisabledReason(facts)).toBeNull();
  });

  it("puts a lost link first", () => {
    expect(saveDisabledReason({ ...facts, link: "reconnecting", readOnly: "copy" })).toBe(
      "Save waits until the connection is back"
    );
    expect(saveDisabledReason({ ...facts, link: "ended" })).toBe(
      "Save is unavailable: the connection was lost"
    );
  });

  it("ignores the link of a local file", () => {
    expect(saveDisabledReason({ ...facts, remote: false, link: "ended" })).toBeNull();
  });

  it("names the encoding before the read-only route", () => {
    expect(saveDisabledReason({ ...facts, encodingReadOnly: true, readOnly: "copy" })).toContain(
      "isn't UTF-8"
    );
  });
});
