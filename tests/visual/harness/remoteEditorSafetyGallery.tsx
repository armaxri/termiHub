/**
 * The remote file editor's safety states (#7097), from the real components in
 * an editor frame: `?state=reconnecting` / `ended` (the toolbar badge and the
 * connection banner), `save-error` (the save-error banner) and `load-error`
 * (the view in place of a file that could not be read: a lost connection),
 * `load-permission` (a file the user may not read), the external-change
 * banners (#8663): `conflict` (the file changed on the server), `gone` (it was
 * deleted or moved) and `reload-error` (a reload that could not read it), and
 * `binary-remote` / `binary-local` (the pane in place of a binary file, #8661).
 * `?theme=` is `dark`
 * (default) or `light`. Audited by tests/visual/remoteEditorSafety.spec.ts.
 */

import React from "react";
import ReactDOM from "react-dom/client";
import { Globe, Save } from "lucide-react";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/FileEditor/FileEditor.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { Button, TooltipProvider } from "../../../app/src/components/ui";
import { ICON_SIZE } from "../../../app/src/components/ui/iconSize";
import { EditorLinkBadge } from "../../../app/src/components/FileEditor/EditorLinkBadge";
import { EditorLinkBanner } from "../../../app/src/components/FileEditor/EditorLinkBanner";
import { EditorLoadError } from "../../../app/src/components/FileEditor/EditorLoadError";
import { EditorBinaryFile } from "../../../app/src/components/FileEditor/EditorBinaryFile";
import { EditorFilePath } from "../../../app/src/components/FileEditor/EditorFilePath";
import { SaveErrorBanner } from "../../../app/src/components/FileEditor/SaveErrorBanner";
import { FileConflictBanner } from "../../../app/src/components/FileEditor/FileConflictBanner";
import { FileGoneBanner } from "../../../app/src/components/FileEditor/FileGoneBanner";
import { fileLocation } from "../../../app/src/components/FileEditor/externalChange";
import {
  describeEditorFailure,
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

/** The editor around a state: toolbar, banners, then the (static) buffer. */
function Frame({ link, children }: { link: RemoteLink; children?: React.ReactNode }) {
  const down = link !== "up";
  return (
    <div className="file-editor" data-testid="remote-editor-frame">
      <div className="file-editor__toolbar">
        <div className="file-editor__path">
          <span className="file-editor__remote-badge">
            <Globe size={ICON_SIZE.xs} />
            Remote
          </span>
          <EditorLinkBadge link={link} />
          <EditorFilePath path={PATH} />
        </div>
        <Button
          variant="secondary"
          size="sm"
          icon={<Save size={ICON_SIZE.sm} />}
          disabled={down}
          title={down ? "Save waits until the connection is back" : "Save"}
        >
          Save
        </Button>
      </div>
      <EditorLinkBanner
        link={link}
        host={HOST}
        dirty
        onSaveLocalCopy={noop}
        onReconnect={link === "reconnecting" ? null : noop}
      />
      {children}
      <pre className="file-editor__editor-container" style={{ margin: 0, padding: 12 }}>
        {BUFFER}
      </pre>
    </div>
  );
}

function Gallery(): React.ReactElement {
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
      <Frame link="up">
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
      <Frame link="up">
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
  return <Frame link={state === "ended" ? "ended" : "reconnecting"} />;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <Gallery />
    </TooltipProvider>
  </React.StrictMode>
);
