import { CutName } from "@/components/ui/TruncatedText";

/**
 * Where an editor path's middle cut starts (#8309): at the separator before
 * its file name, so `/etc/nginx/sites-available/app.conf` narrows to
 * `/etc/ngi…/app.conf` and the file name stays whole. `undefined` when there
 * is no directory before the name (the shared default cut applies then).
 */
export function editorPathTailStart(path: string): number | undefined {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return at > 0 && at < path.length - 1 ? at : undefined;
}

/** Props for {@link EditorFilePath}. */
export interface EditorFilePathProps {
  /** The file's path as shown (`/etc/x.conf`, `C:\Users\me\x.conf`). */
  path: string;
}

/**
 * The editor toolbar's file path (#8309): left to right exactly as it is, the
 * leading `/` first, cut in its middle when it does not fit so the file name
 * stays visible, and named in full in the shared tooltip once cut (#9873). It replaces a
 * `direction: rtl` cut that moved the neutral leading `/` to the end.
 */
export function EditorFilePath({ path }: EditorFilePathProps) {
  return (
    <span className="file-editor__filepath" dir="ltr" data-testid="file-editor-filepath">
      <CutName text={path} tailStart={editorPathTailStart(path)} tooltip side="bottom" />
    </span>
  );
}
