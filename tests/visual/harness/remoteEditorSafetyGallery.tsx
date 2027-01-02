/**
 * The remote file editor's safety states (#7097), from the real components in
 * an editor frame under the editor's real toolbar (#10115): `?state=reconnecting` / `ended` (the toolbar badge and the
 * connection banner), `session-lost` (the banner of a session lost for good,
 * offering Start new shell, #9004), `save-error` (the save-error banner) and `load-error`
 * (the view in place of a file that could not be read: a lost connection),
 * `load-permission` (a file the user may not read), the external-change
 * banners (#8663): `conflict` (the file changed on the server), `gone` (it was
 * deleted or moved) and `reload-error` (a reload that could not read it), and
 * `binary-remote` / `binary-local` (the pane in place of a binary file, #8661),
 * and the rest of the editor's states on the shared components (#8665):
 * `loading`, `large-file`, `large-reload`, `large-reload-dirty` (a file that
 * grew too large while the buffer has unsaved edits: the shared conflict with
 * the size caveat, #10111), `read-only` (the sudo route),
 * `read-only-copy`, `encoding`, `ftp`, `line-endings`, `save-pending` (a save
 * tried with the session ended: the one link banner with Reconnect and save,
 * #10112) and `stacked` (a lost link with a pending save, a deleted file and
 * an advisory at once, in their order), and `gone-reconnecting` /
 * `conflict-ended` (the file banners while the link is down: their server
 * actions off with the toolbar Save's reason, #10302).
 * `?theme=` is `dark`
 * (default) or `light`. Audited by tests/visual/remoteEditorSafety.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/FileEditor/FileEditor.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import { EditorLinkBanner } from "../../../app/src/components/FileEditor/EditorLinkBanner";
import { EditorLoadError } from "../../../app/src/components/FileEditor/EditorLoadError";
import { EditorBinaryFile } from "../../../app/src/components/FileEditor/EditorBinaryFile";
import {
  EditorToolbar,
  type EditorToolbarProps,
} from "../../../app/src/components/FileEditor/EditorToolbar";
import { SaveErrorBanner } from "../../../app/src/components/FileEditor/SaveErrorBanner";
import { FileConflictBanner } from "../../../app/src/components/FileEditor/FileConflictBanner";
import { FileGoneBanner } from "../../../app/src/components/FileEditor/FileGoneBanner";
import { EditorAdvisoryNotice } from "../../../app/src/components/FileEditor/EditorAdvisoryNotice";
import { EditorLargeFileGuard } from "../../../app/src/components/FileEditor/EditorLargeFileGuard";
import { EditorLoadingPane } from "../../../app/src/components/FileEditor/EditorLoadingPane";
import { LargeReloadNotice } from "../../../app/src/components/FileEditor/LargeReloadNotice";
import { fileLocation } from "../../../app/src/components/FileEditor/externalChange";
import {
  describeEditorFailure,
  linkDownReason,
  type RemoteLink,
} from "../../../app/src/components/FileEditor/remoteEditorSafety";

const params = new URLSearchParams(location.search);
applyTheme(params.get("theme") === "light" ? "light" : "dark");
const state = params.get("state") ?? "reconnecting";

const HOST = "build.example.com";
const PATH = "/etc/nginx/sites-available/build.example.com.conf";
const FILE = "build.example.com.conf";
const BUFFER = [
  "server {",
  "    listen 443 ssl;",
  `    server_name ${HOST};`,
  "    root /var/www/build;",
  "    # unsaved edit: raise the upload limit",
  "    client_max_body_size 64m;",
  "}",
].join("\n");

const noop = (): void => {};

/** The toolbar facts a state sets; the rest are a dirty, writable remote file. */
type ToolbarFacts = Partial<
  Pick<
    EditorToolbarProps,
    "readOnlyFile" | "readOnly" | "encodingReadOnly" | "ftp" | "fileGone" | "changedOn"
  >
>;

/** The editor around a state: the real toolbar, banners, then the (static) buffer. */
function Frame({
  link,
  lost = false,
  savePending = false,
  toolbar = {},
  children,
}: {
  link: RemoteLink;
  /** The live session is lost for good (#9004): Start new shell, not Reconnect. */
  lost?: boolean;
  /** A save did not happen because the link is down (#10112). */
  savePending?: boolean;
  /** What the toolbar knows about the file (#10115). */
  toolbar?: ToolbarFacts;
  children?: React.ReactNode;
}) {
  return (
    <div className="file-editor" data-testid="remote-editor-frame">
      <EditorToolbar
        remote
        link={link}
        host={HOST}
        path={PATH}
        fileName={FILE}
        readOnlyFile={false}
        ftp={false}
        elevated={false}
        unsavedScratch={false}
        execCapable
        dirty
        readOnly={null}
        encodingReadOnly={false}
        fileGone={false}
        changedOn={null}
        canSaveCopy
        onSaveCopy={noop}
        onSave={() => undefined}
        {...toolbar}
      />
      <EditorLinkBanner
        link={link}
        host={HOST}
        dirty
        onSaveLocalCopy={noop}
        onReconnect={link === "reconnecting" || lost ? null : noop}
        onStartNewShell={lost ? noop : null}
        savePendingFile={savePending ? FILE : null}
        onReconnectAndSave={noop}
      />
      {children}
      <pre className="file-editor__editor-container" style={{ margin: 0, padding: 12 }}>
        {BUFFER}
      </pre>
    </div>
  );
}

/** A full-pane state in the editor's frame. */
function Pane({ children }: { children: React.ReactNode }) {
  return (
    <div className="file-editor" data-testid="remote-editor-frame">
      {children}
    </div>
  );
}

/** The toolbar each advisory state shows in the app (#10115). */
const ADVISORY_TOOLBARS: Record<string, ToolbarFacts> = {
  "read-only": { readOnlyFile: true, readOnly: "sudo" },
  "read-only-copy": { readOnlyFile: true, readOnly: "copy" },
  encoding: { encodingReadOnly: true },
  ftp: { ftp: true },
};

const ADVISORIES = {
  "read-only": { kind: "read-only", route: "sudo", remote: true, host: HOST },
  "read-only-copy": { kind: "read-only", route: "copy", remote: true, host: HOST },
  encoding: { kind: "encoding", encoding: "ISO-8859-1" },
  ftp: { kind: "ftp" },
  "line-endings": { kind: "line-endings", writesAs: "CRLF" },
} as const;

/** The editor's other states (#8665), or `null` for a state drawn below. */
function SharedState(): React.ReactElement | null {
  if (state === "loading") {
    return (
      <Pane>
        <EditorLoadingPane fileName={FILE} onCancel={noop} onClose={noop} />
      </Pane>
    );
  }
  if (state === "large-file") {
    return (
      <Pane>
        <EditorLargeFileGuard
          fileName="access.log"
          size={268_435_456}
          onOpen={noop}
          onDownload={noop}
          onClose={noop}
        />
      </Pane>
    );
  }
  if (state === "large-reload") {
    return (
      <Frame link="up">
        <LargeReloadNotice
          size={52_428_800}
          location={fileLocation(true, HOST)}
          onReload={noop}
          onDismiss={noop}
        />
      </Frame>
    );
  }
  if (state === "large-reload-dirty") {
    // With unsaved edits a grown file is the shared conflict, never a silent
    // Reload anyway (#10111).
    return (
      <Frame link="up" toolbar={{ changedOn: `on ${HOST}` }}>
        <FileConflictBanner
          location={fileLocation(true, HOST)}
          onReload={noop}
          onKeep={noop}
          onCompare={noop}
          grownSize={52_428_800}
        />
      </Frame>
    );
  }
  if (state in ADVISORIES) {
    return (
      <Frame link="up" toolbar={ADVISORY_TOOLBARS[state]}>
        <EditorAdvisoryNotice
          advisory={ADVISORIES[state as keyof typeof ADVISORIES]}
          onDismiss={noop}
        />
      </Frame>
    );
  }
  if (state === "stacked") {
    return (
      <Frame
        link="ended"
        savePending
        toolbar={{ readOnlyFile: true, readOnly: "sudo", fileGone: true }}
      >
        <FileGoneBanner
          fileName={FILE}
          host={HOST}
          onRecreate={noop}
          onSaveCopy={noop}
          onClose={noop}
          linkDownReason={linkDownReason(true, "ended")}
        />
        <EditorAdvisoryNotice
          advisory={{ ...ADVISORIES["read-only"], linkDown: true }}
          onDismiss={noop}
        />
      </Frame>
    );
  }
  return null;
}

function Gallery(): React.ReactElement {
  const shared = SharedState();
  if (shared) return shared;
  if (state === "binary-remote" || state === "binary-local") {
    return (
      <div className="file-editor" data-testid="remote-editor-frame">
        <EditorBinaryFile
          fileName="release-2026.12.tar.gz"
          onDownload={state === "binary-remote" ? noop : undefined}
          onShowInFolder={state === "binary-local" ? noop : undefined}
          onClose={noop}
        />
      </div>
    );
  }
  if (state === "load-error") {
    return (
      <div className="file-editor" data-testid="remote-editor-frame">
        <EditorLoadError
          failure={describeEditorFailure("open", FILE, new Error("session not found"), {
            remote: true,
            link: "up",
            host: HOST,
          })}
          onRetry={noop}
          onReconnect={noop}
          onClose={noop}
        />
      </div>
    );
  }
  if (state === "load-permission") {
    return (
      <div className="file-editor" data-testid="remote-editor-frame">
        <EditorLoadError
          failure={describeEditorFailure("open", FILE, new Error("Permission denied"), {
            remote: true,
            link: "up",
            host: HOST,
          })}
          onRetry={noop}
          onClose={noop}
        />
      </div>
    );
  }
  if (state === "conflict") {
    return (
      <Frame link="up" toolbar={{ changedOn: `on ${HOST}` }}>
        <FileConflictBanner
          location={fileLocation(true, HOST)}
          onReload={noop}
          onKeep={noop}
          onCompare={noop}
        />
      </Frame>
    );
  }
  if (state === "gone") {
    return (
      <Frame link="up" toolbar={{ fileGone: true }}>
        <FileGoneBanner
          fileName={FILE}
          host={HOST}
          onRecreate={noop}
          onSaveCopy={noop}
          onClose={noop}
        />
      </Frame>
    );
  }
  if (state === "gone-reconnecting") {
    // The server actions are off with the toolbar Save's reason (#10302).
    return (
      <Frame link="reconnecting" toolbar={{ fileGone: true }}>
        <FileGoneBanner
          fileName={FILE}
          host={HOST}
          onRecreate={noop}
          onSaveCopy={noop}
          onClose={noop}
          linkDownReason={linkDownReason(true, "reconnecting")}
        />
      </Frame>
    );
  }
  if (state === "conflict-ended") {
    return (
      <Frame link="ended" toolbar={{ changedOn: `on ${HOST}` }}>
        <FileConflictBanner
          location={fileLocation(true, HOST)}
          onReload={noop}
          onKeep={noop}
          onCompare={noop}
          linkDownReason={linkDownReason(true, "ended")}
        />
      </Frame>
    );
  }
  if (state === "reload-error") {
    return (
      <Frame link="up">
        <SaveErrorBanner
          failure={describeEditorFailure("reload", FILE, new Error("Permission denied"), {
            remote: true,
            link: "up",
            host: HOST,
          })}
          onRetry={noop}
          onDismiss={noop}
        />
      </Frame>
    );
  }
  if (state === "save-error") {
    return (
      <Frame link="up">
        <SaveErrorBanner
          failure={describeEditorFailure("save", FILE, new Error("channel closed"), {
            remote: true,
            link: "up",
            host: HOST,
          })}
          onRetry={noop}
          onReconnect={noop}
          onSaveLocalCopy={noop}
          onDismiss={noop}
        />
      </Frame>
    );
  }
  if (state === "save-pending") return <Frame link="ended" savePending />;
  if (state === "session-lost") return <Frame link="ended" lost />;
  return <Frame link={state === "ended" ? "ended" : "reconnecting"} />;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <Gallery />
    </TooltipProvider>
  </React.StrictMode>
);
