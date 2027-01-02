/**
 * The file editor's status-bar menus (#8667): encoding, line endings and
 * language are all the one StatusBarMenu, each ticking its current value.
 * Encoding shows what the probe read (#8661) with the choices it can't take
 * disabled and explained; line endings say what a save writes and convert a
 * mixed file; the language menu keeps a choice for every file of its type.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { AppSettings } from "@/types/connection";
import type { EditorActions, EditorStatus } from "@/types/terminal";

const settings = vi.hoisted(() => ({ fileLanguageMappings: undefined as unknown }));
vi.mock("@/store/useProjectedSettings", () => ({
  useProjectedSettings: () => settings,
}));

const editorCommands = vi.hoisted(() => ({ runOnActiveEditor: vi.fn() }));
vi.mock("@/services/editorCommands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/editorCommands")>()),
  runOnActiveEditor: editorCommands.runOnActiveEditor,
}));

const toasts = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock("@/components/ui", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/components/ui")>();
  return { ...real, toast: Object.assign(Object.create(real.toast), toasts) };
});

import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { flushAsync } from "@/test/flushAsync";
import { EditorStatusItems, alwaysOpenPattern, indentLabel } from "./EditorStatusItems";

function status(overrides: Partial<EditorStatus> = {}): EditorStatus {
  return {
    line: 1,
    column: 1,
    language: "ini",
    availableLanguages: [
      { id: "ini", name: "INI" },
      { id: "shell", name: "Shell Script" },
      { id: "plaintext", name: "Plain Text" },
    ],
    eol: "LF",
    tabSize: 4,
    insertSpaces: true,
    encoding: "UTF-8",
    encodingEditable: true,
    mixedEol: false,
    fileName: "nginx.conf",
    ...overrides,
  };
}

describe("EditorStatusItems menus (#8667)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actions: { [K in keyof Required<EditorActions>]: ReturnType<typeof vi.fn> };
  let updateSettingsWith: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    settings.fileLanguageMappings = undefined;
    toasts.success.mockClear();
    editorCommands.runOnActiveEditor.mockClear();
    actions = {
      setIndent: vi.fn(),
      toggleEol: vi.fn(),
      setEol: vi.fn(),
      setLanguage: vi.fn(),
      moveCursor: vi.fn(),
      saveCopy: vi.fn(),
    };
    updateSettingsWith = vi.fn();
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({
      editorActions: actions as unknown as EditorActions,
      updateSettingsWith: updateSettingsWith as never,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(s: EditorStatus) {
    await act(async () => {
      root.render(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(EditorStatusItems, { editorStatus: s })
        )
      );
    });
    await flushAsync();
  }

  const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  async function open(id: string) {
    const trigger = q(id)!;
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();
  }

  function click(el: HTMLElement) {
    act(() => {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
  }

  describe("cursor position (#8718)", () => {
    it("is a button that opens Go to line through the editor's one action", async () => {
      await render(status({ line: 12, column: 5 }));
      const position = q("status-bar-position")!;
      expect(position.tagName).toBe("BUTTON");
      expect(position.textContent).toBe("Ln 12, Col 5");
      expect(position.className).toContain("status-bar__item--interactive");

      click(position);
      expect(editorCommands.runOnActiveEditor).toHaveBeenCalledWith("editor-go-to-line");
    });
  });

  describe("indentation (#8718)", () => {
    it("ticks the current indentation, in the words the bar shows", async () => {
      await render(status({ tabSize: 4, insertSpaces: true }));
      expect(q("status-bar-tab-size")!.textContent).toBe("Spaces: 4");
      await open("status-bar-tab-size");

      const current = q("indent-spaces-4")!;
      expect(current.getAttribute("role")).toBe("menuitemradio");
      expect(current.getAttribute("aria-checked")).toBe("true");
      expect(current.textContent).toBe("Spaces: 4");
      for (const id of ["indent-spaces-2", "indent-tabs-4", "indent-tabs-8"]) {
        expect(q(id)!.getAttribute("aria-checked")).toBe("false");
      }
      expect(q("indent-tabs-2")!.textContent).toBe("Tab size: 2");

      click(q("indent-tabs-2")!);
      expect(actions.setIndent).toHaveBeenCalledWith(2, false);
    });

    it("ticks a tab size and leaves the current choice alone", async () => {
      await render(status({ tabSize: 8, insertSpaces: false }));
      expect(q("status-bar-tab-size")!.textContent).toBe("Tab size: 8");
      await open("status-bar-tab-size");
      expect(q("indent-tabs-8")!.getAttribute("aria-checked")).toBe("true");
      expect(q("indent-spaces-8")!.getAttribute("aria-checked")).toBe("false");

      click(q("indent-tabs-8")!);
      expect(actions.setIndent).not.toHaveBeenCalled();
    });

    it("names an indentation the same way on the bar and the rows", () => {
      expect(indentLabel(4, true)).toBe("Spaces: 4");
      expect(indentLabel(2, false)).toBe("Tab size: 2");
    });
  });

  describe("encoding", () => {
    it("is a menu that ticks the detected encoding and says a save keeps it", async () => {
      await render(status({ encoding: "UTF-8 with BOM" }));
      expect(q("status-bar-encoding")!.tagName).toBe("BUTTON");
      expect(q("status-bar-encoding")!.textContent).toBe("UTF-8 with BOM");
      await open("status-bar-encoding");

      const current = q("encoding-current")!;
      expect(current.getAttribute("aria-checked")).toBe("true");
      expect(current.textContent).toContain("UTF-8 with BOM");
      expect(current.textContent).toContain("Saving writes this encoding back.");
      expect(document.body.textContent).toContain("Encoding, read from the file");
      // No entry that can never be enabled (#10305).
      expect(q("encoding-reopen")).toBeNull();
      expect(document.body.textContent).not.toContain("Reopen with another encoding");
      expect(q("encoding-save-utf8")).toBeNull();
    });

    it("offers a non-UTF-8 file an enabled Save a UTF-8 copy (#10305)", async () => {
      await render(status({ encoding: "Windows-1252", encodingEditable: false }));
      await open("status-bar-encoding");

      expect(q("encoding-current")!.textContent).toContain("Read-only: saving is off.");
      const copy = q("encoding-save-utf8")!;
      expect(copy.getAttribute("aria-disabled")).toBeNull();
      expect(copy.textContent).toContain("Save a UTF-8 copy…");
      expect(copy.textContent).toContain(
        "The copy is written as UTF-8; the original stays in Windows-1252."
      );
      expect(document.body.textContent).not.toContain("Save as UTF-8");
      click(copy);
      expect(actions.saveCopy).toHaveBeenCalledTimes(1);
    });

    it("leaves Save a UTF-8 copy out while no editor can write one", async () => {
      useAppStore.setState({
        editorActions: { ...actions, saveCopy: undefined } as unknown as EditorActions,
      });
      await render(status({ encoding: "UTF-16 LE", encodingEditable: false }));
      await open("status-bar-encoding");
      expect(q("encoding-save-utf8")).toBeNull();
    });

    it("tells a scratch buffer that saving writes UTF-8, not 'read from the file'", async () => {
      await render(status({ fileName: undefined }));
      await open("status-bar-encoding");

      expect(document.body.textContent).not.toContain("read from the file");
      expect(q("encoding-current")!.textContent).toContain("Saving writes UTF-8.");
      expect(document.body.textContent).not.toContain("Saving writes this encoding back.");
    });
  });

  describe("line endings", () => {
    it("ticks the current ending, says what a save writes, and switches", async () => {
      await render(status({ eol: "LF" }));
      expect(q("status-bar-eol")!.textContent).toBe("LF");
      await open("status-bar-eol");

      expect(document.body.textContent).toContain("Saving writes LF");
      expect(q("eol-lf")!.getAttribute("aria-checked")).toBe("true");
      expect(q("eol-lf")!.textContent).toContain("LF (Unix/macOS)");
      expect(q("eol-crlf")!.getAttribute("aria-checked")).toBe("false");
      expect(q("eol-crlf")!.textContent).toContain("CRLF (Windows)");

      click(q("eol-crlf")!);
      expect(actions.setEol).toHaveBeenCalledWith("CRLF");
      expect(actions.toggleEol).not.toHaveBeenCalled();
    });

    it("choosing the current ending changes nothing", async () => {
      await render(status({ eol: "CRLF" }));
      await open("status-bar-eol");
      click(q("eol-crlf")!);
      expect(actions.setEol).not.toHaveBeenCalled();
    });

    it("shows Mixed for a mixed file and offers to convert it", async () => {
      await render(status({ eol: "LF", mixedEol: true }));
      expect(q("status-bar-eol")!.textContent).toBe("Mixed");
      await open("status-bar-eol");

      expect(document.body.textContent).toContain("Mixed LF and CRLF: convert every line to");
      expect(q("eol-lf")!.getAttribute("aria-checked")).toBe("false");
      expect(q("eol-crlf")!.getAttribute("aria-checked")).toBe("false");
      expect(q("eol-lf")!.textContent).toContain("Convert to LF (Unix/macOS)");

      // Converting to the dominant ending still converts.
      click(q("eol-lf")!);
      expect(actions.setEol).toHaveBeenCalledWith("LF");
    });

    it("disables both endings of a read-only file, with the reason", async () => {
      await render(status({ encoding: "UTF-16 LE", encodingEditable: false }));
      await open("status-bar-eol");
      for (const id of ["eol-lf", "eol-crlf"]) {
        expect(q(id)!.getAttribute("aria-disabled")).toBe("true");
        expect(q(id)!.textContent).toContain("Read-only file: its line endings can't change.");
      }
    });
  });

  describe("language", () => {
    it("ticks the current language and switches to another", async () => {
      await render(status());
      await open("status-bar-language");

      expect(q("lang-ini")!.getAttribute("aria-checked")).toBe("true");
      expect(q("lang-shell")!.getAttribute("aria-checked")).toBe("false");
      click(q("lang-shell")!);
      expect(actions.setLanguage).toHaveBeenCalledWith("shell");
    });

    it("'Always open *.conf as INI' writes the file-type mapping", async () => {
      settings.fileLanguageMappings = { ".log": "plaintext" };
      await render(status());
      await open("status-bar-language");

      const always = q("lang-always-open")!;
      expect(always.textContent).toBe("Always open *.conf as INI");
      click(always);

      expect(updateSettingsWith).toHaveBeenCalledTimes(1);
      const update = updateSettingsWith.mock.calls[0][0] as (s: AppSettings) => AppSettings;
      const before = { fileLanguageMappings: { ".log": "plaintext" } } as unknown as AppSettings;
      expect(update(before).fileLanguageMappings).toEqual({ ".log": "plaintext", ".conf": "ini" });
      expect(toasts.success).toHaveBeenCalledWith("*.conf files now open as INI.");
    });

    it("shows the mapping as already set when it matches", async () => {
      settings.fileLanguageMappings = { ".conf": "ini" };
      await render(status());
      await open("status-bar-language");

      const always = q("lang-always-open")!;
      expect(always.getAttribute("aria-disabled")).toBe("true");
      expect(always.textContent).toContain(
        "Already set in Settings ▸ Editor ▸ File type mappings."
      );
    });

    it("maps a file without an extension by its name, and offers nothing for a scratch buffer", async () => {
      await render(status({ fileName: "Jenkinsfile" }));
      await open("status-bar-language");
      expect(q("lang-always-open")!.textContent).toBe("Always open Jenkinsfile as INI");
      act(() => root.unmount());
      root = createRoot(container);

      await render(status({ fileName: undefined }));
      await open("status-bar-language");
      expect(q("lang-always-open")).toBeNull();
    });
  });
});

describe("alwaysOpenPattern", () => {
  it("keys on the extension, else the whole name, and refuses what the settings form would", () => {
    expect(alwaysOpenPattern("nginx.conf")).toBe(".conf");
    expect(alwaysOpenPattern("archive.tar.gz")).toBe(".gz");
    expect(alwaysOpenPattern("Makefile")).toBe("Makefile");
    expect(alwaysOpenPattern(".gitignore")).toBe(".gitignore");
    expect(alwaysOpenPattern("my notes")).toBeUndefined();
  });
});
