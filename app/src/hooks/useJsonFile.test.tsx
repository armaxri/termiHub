import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act, createElement } from "react";
import { createRoot, Root } from "react-dom/client";

const dialogSave = vi.fn();
const dialogOpen = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: (...args: unknown[]) => dialogSave(...args),
  open: (...args: unknown[]) => dialogOpen(...args),
}));

const fsWriteTextFile = vi.fn();
const fsReadTextFile = vi.fn();
vi.mock("@tauri-apps/plugin-fs", () => ({
  writeTextFile: (...args: unknown[]) => fsWriteTextFile(...args),
  readTextFile: (...args: unknown[]) => fsReadTextFile(...args),
}));

const apiSaveExportFile = vi.fn();
vi.mock("@/services/api", () => ({
  saveExportFile: (...args: unknown[]) => apiSaveExportFile(...args),
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("@/components/ui", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
    failure: (f: ToastFailure) => failureTo(toastError, f),
  },
}));

import { useJsonFileExport, useJsonFileImport, JsonFileExportOptions } from "./useJsonFile";

let exportFn: (options: JsonFileExportOptions) => Promise<void>;
let importFn: (onParsed: (json: string) => void | Promise<void>) => Promise<void>;

function Harness() {
  exportFn = useJsonFileExport("macros");
  importFn = useJsonFileImport("macros");
  return null;
}

describe("useJsonFileExport / useJsonFileImport", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(createElement(Harness)));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  describe("export", () => {
    it("writes the content to the chosen file and toasts success", async () => {
      dialogSave.mockResolvedValue("/out/macros.json");
      apiSaveExportFile.mockResolvedValue(undefined);
      await act(async () => {
        await exportFn({
          defaultPath: "termihub-macros.json",
          content: "DATA",
          successMessage: "Exported 2 macros",
        });
      });
      expect(apiSaveExportFile).toHaveBeenCalledWith("/out/macros.json", "DATA", {
        private: false,
      });
      // #7687: saved atomically by the backend, never via the webview write.
      expect(fsWriteTextFile).not.toHaveBeenCalled();
      expect(toastSuccess).toHaveBeenCalledWith("Exported 2 macros");
      expect(toastError).not.toHaveBeenCalled();
    });

    it("resolves an async content factory before writing", async () => {
      dialogSave.mockResolvedValue("/out/macros.json");
      apiSaveExportFile.mockResolvedValue(undefined);
      await act(async () => {
        await exportFn({
          defaultPath: "x.json",
          content: async () => "GENERATED",
          successMessage: "ok",
        });
      });
      expect(apiSaveExportFile).toHaveBeenCalledWith("/out/macros.json", "GENERATED", {
        private: false,
      });
    });

    it("calls onWritten only after the file is written", async () => {
      const onWritten = vi.fn();
      dialogSave.mockResolvedValueOnce("/out/macros.json").mockResolvedValueOnce(null);
      apiSaveExportFile.mockResolvedValue(undefined);
      await act(async () => {
        await exportFn({ defaultPath: "x.json", content: "DATA", successMessage: "ok", onWritten });
      });
      expect(onWritten).toHaveBeenCalledTimes(1);
      await act(async () => {
        await exportFn({ defaultPath: "x.json", content: "DATA", successMessage: "ok", onWritten });
      });
      expect(onWritten).toHaveBeenCalledTimes(1);
    });

    it("is a silent no-op when the save dialog is cancelled", async () => {
      dialogSave.mockResolvedValue(null);
      await act(async () => {
        await exportFn({ defaultPath: "x.json", content: "DATA", successMessage: "ok" });
      });
      expect(apiSaveExportFile).not.toHaveBeenCalled();
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("surfaces a labelled error toast when the write fails", async () => {
      dialogSave.mockResolvedValue("/out/macros.json");
      apiSaveExportFile.mockRejectedValue(new Error("disk full"));
      await act(async () => {
        await exportFn({ defaultPath: "x.json", content: "DATA", successMessage: "ok" });
      });
      expect(toastError).toHaveBeenCalledWith("Couldn't export macros — disk full");
      expect(toastSuccess).not.toHaveBeenCalled();
    });

    it("surfaces a content-factory failure without opening the save dialog", async () => {
      await act(async () => {
        await exportFn({
          defaultPath: "x.json",
          content: () => {
            throw new Error("serialize boom");
          },
          successMessage: "ok",
        });
      });
      expect(dialogSave).not.toHaveBeenCalled();
      expect(toastError).toHaveBeenCalledWith("Couldn't export macros — serialize boom");
    });
  });

  describe("import", () => {
    it("reads the chosen file and hands its text to onParsed", async () => {
      dialogOpen.mockResolvedValue("/in/macros.json");
      fsReadTextFile.mockResolvedValue('{"macros":[]}');
      const onParsed = vi.fn();
      await act(async () => {
        await importFn(onParsed);
      });
      expect(onParsed).toHaveBeenCalledWith('{"macros":[]}');
      expect(toastError).not.toHaveBeenCalled();
    });

    it("is a silent no-op when the open dialog is cancelled", async () => {
      dialogOpen.mockResolvedValue(null);
      const onParsed = vi.fn();
      await act(async () => {
        await importFn(onParsed);
      });
      expect(fsReadTextFile).not.toHaveBeenCalled();
      expect(onParsed).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("ignores a multi-selection array result", async () => {
      dialogOpen.mockResolvedValue(["/a.json", "/b.json"]);
      const onParsed = vi.fn();
      await act(async () => {
        await importFn(onParsed);
      });
      expect(fsReadTextFile).not.toHaveBeenCalled();
      expect(onParsed).not.toHaveBeenCalled();
    });

    it("surfaces a labelled error toast when the read fails", async () => {
      dialogOpen.mockResolvedValue("/in/macros.json");
      fsReadTextFile.mockRejectedValue(new Error("nope"));
      const onParsed = vi.fn();
      await act(async () => {
        await importFn(onParsed);
      });
      expect(onParsed).not.toHaveBeenCalled();
      expect(toastError).toHaveBeenCalledWith("Couldn't import macros — nope");
    });

    it("surfaces a labelled error toast when onParsed throws", async () => {
      dialogOpen.mockResolvedValue("/in/macros.json");
      fsReadTextFile.mockResolvedValue("{ bad json");
      await act(async () => {
        await importFn(() => {
          throw new Error("parse failed");
        });
      });
      expect(toastError).toHaveBeenCalledWith("Couldn't import macros — parse failed");
    });
  });
});
