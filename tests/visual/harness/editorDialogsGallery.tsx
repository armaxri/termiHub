/**
 * The file editor's dialogs (#10115), from the real components: `?state=` is
 * `save-guard-conflict` (a Save over a file that changed on the server),
 * `save-guard-gone` (a Save over a file that was deleted or moved), `compare`
 * (the diff of the server's version against the buffer), `save-copy` (Save a
 * copy… of a remote file: on the server or on this computer),
 * `save-copy-conflict` (that copy aimed at a file that already exists: the
 * shared conflict question, #10303), `sudo-prompt`
 * (Save with sudo…, first try), `sudo-rejected` (the password was wrong),
 * `unsaved` (closing a file tab with unsaved changes) and `unsaved-blocked`
 * (the same while Save is off: the connection was lost). `?theme=` is `dark`
 * (default) or `light`. Audited by tests/visual/editorDialogs.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/FileEditor/FileEditor.css";
import { applyTheme, getCurrentTheme } from "../../../app/src/themes/engine";

// The store module touches IPC when it loads; nothing here needs a backend.
mockIPC(() => undefined);

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");
const state = params.get("state") ?? "save-guard-conflict";

const { TooltipProvider, UnsavedChangesDialog } = await import("../../../app/src/components/ui");
const { SaveGuardDialog } = await import("../../../app/src/components/FileEditor/SaveGuardDialog");
const { SaveCopyDialog } = await import("../../../app/src/components/FileEditor/SaveCopyDialog");
const { FileMoveConflictDialog } =
  await import("../../../app/src/components/Sidebar/FileMoveConflictDialog");
const { saveCopyConflict } =
  await import("../../../app/src/components/FileEditor/saveCopyConflict");
const { SudoPromptDialog } =
  await import("../../../app/src/components/FileEditor/SudoPromptDialog");
const { fileLocation } = await import("../../../app/src/components/FileEditor/externalChange");
const { closeSaveBlocked } =
  await import("../../../app/src/components/FileEditor/closeSaveBlocked");

const HOST = "build.example.com";
const PATH = "/etc/nginx/sites-available/build.example.com.conf";
const FILE = "build.example.com.conf";
const LOCATION = fileLocation(true, HOST);
const THEIRS = [
  "server {",
  "    listen 443 ssl;",
  `    server_name ${HOST};`,
  "    root /var/www/build;",
  "    client_max_body_size 16m;",
  "}",
].join("\n");
const YOURS = [
  "server {",
  "    listen 443 ssl;",
  `    server_name ${HOST};`,
  "    root /var/www/build;",
  "    # raise the upload limit",
  "    client_max_body_size 64m;",
  "}",
].join("\n");

const noop = (): void => {};

/** The Compare dialog, which needs Monaco loaded and themed first. */
async function compareDialog(): Promise<React.ReactElement> {
  const monaco = await import("monaco-editor");
  const { loader } = await import("@monaco-editor/react");
  loader.config({ monaco });
  const { getMonacoTheme, registerCustomMonacoLanguages } =
    await import("../../../app/src/utils/monacoCustomLanguages");
  await registerCustomMonacoLanguages();
  const { CompareDialog } = await import("../../../app/src/components/FileEditor/CompareDialog");
  return (
    <CompareDialog
      open
      fileName={FILE}
      location={LOCATION}
      theirs={THEIRS}
      yours={YOURS}
      language="ini"
      theme={getMonacoTheme(getCurrentTheme())}
      onReload={noop}
      onKeep={noop}
      onClose={noop}
    />
  );
}

/** The dialog for `state`. */
async function dialog(): Promise<React.ReactElement> {
  switch (state) {
    case "save-guard-gone":
    case "save-guard-conflict":
      return (
        <SaveGuardDialog
          kind={state === "save-guard-gone" ? "gone" : "conflict"}
          fileName={FILE}
          location={LOCATION}
          onSave={() => Promise.resolve()}
          onReload={noop}
          onCompare={noop}
          onSaveCopy={noop}
          onCancel={noop}
        />
      );
    case "compare":
      return compareDialog();
    case "save-copy":
      return (
        <SaveCopyDialog
          open
          defaultPath="/etc/nginx/sites-available/build.example.com (copy).conf"
          hostName={HOST}
          onSubmit={noop}
          onCancel={noop}
        />
      );
    case "save-copy-conflict":
      return (
        <FileMoveConflictDialog
          pending={saveCopyConflict({
            destPath: PATH,
            listing: [
              {
                name: FILE,
                path: PATH,
                isDirectory: false,
                size: 1843,
                modified: "2026-12-20T08:15:00Z",
                permissions: "rw-r--r--",
                writable: null,
              },
            ],
            size: 1874,
            modified: "2027-01-02T14:30:00Z",
          })}
          onConfirm={noop}
          onKeepBoth={noop}
          onCancel={noop}
        />
      );
    case "sudo-prompt":
    case "sudo-rejected":
      return (
        <SudoPromptDialog
          open
          hostLabel={`deploy@${HOST}:22`}
          targetPath={PATH}
          attempt={state === "sudo-rejected" ? 2 : 1}
          maxAttempts={3}
          onSubmit={noop}
          onCancel={noop}
        />
      );
    case "unsaved":
    case "unsaved-blocked":
      return (
        <UnsavedChangesDialog
          open
          subject="file"
          name={FILE}
          onCancel={noop}
          onJustClose={noop}
          onSaveAndClose={noop}
          saveBlocked={
            state === "unsaved-blocked"
              ? closeSaveBlocked({
                  link: "ended",
                  linkDown: true,
                  host: HOST,
                  readOnlyCopy: false,
                  encodingReadonly: false,
                })
              : undefined
          }
        />
      );
    default:
      throw new Error(`unknown state ${state}`);
  }
}

const shown = await dialog();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>{shown}</TooltipProvider>
  </React.StrictMode>
);
