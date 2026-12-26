import { useCallback, useRef } from "react";
import { fileDropDirAt } from "@/components/FileList";
import { useOsFileDrop } from "@/hooks/useOsFileDrop";
import { refuseOsFileDrop } from "@/utils/osFileDrop";
import type { PaneListing } from "./usePaneListing";

/**
 * Files dragged in from Finder or Explorer onto a transfer pane (#8999), as
 * onto the File browser: they land in the folder row under the pointer
 * (#8932), else in the folder shown.
 */
export interface TransferPaneOsDrop {
  /** Why a drop here is refused now (the link is down, #8997), or `null`. */
  refusal: string | null;
  /** The host the overlay names ("on build box"); `null` for this computer. */
  host: string | null;
  /** Copy the dropped local paths into `destDir`. */
  onDrop: (paths: string[], destDir: string) => void;
}

/**
 * The File browser's OS drop for one transfer pane (#8999): `useOsFileDrop`
 * over the pane, hit-testing its folder rows with `fileDropDirAt`, refusing
 * a drop while `osDrop.refusal` says why or onto a read-only folder.
 * `setDropRef` is the pane's own row-drag drop target, merged into the
 * returned `setSectionRef`. Without `osDrop` the pane takes no OS drop.
 */
export function useTransferPaneOsDrop(
  osDrop: TransferPaneOsDrop | undefined,
  listing: Pick<PaneListing, "entries" | "path">,
  setDropRef: (el: HTMLElement | null) => void
): {
  setSectionRef: (el: HTMLElement | null) => void;
  isDragOver: boolean;
  dropDir: string | null;
} {
  const sectionRef = useRef<HTMLElement | null>(null);
  const setSectionRef = useCallback(
    (el: HTMLElement | null) => {
      sectionRef.current = el;
      setDropRef(el);
    },
    [setDropRef]
  );
  const dropDirAt = useCallback(
    (pos: { x: number; y: number }) => fileDropDirAt(sectionRef.current, pos.x, pos.y),
    []
  );
  const { entries, path } = listing;
  const handleDrop = useCallback(
    (paths: string[], dir: string | null) => {
      if (!osDrop || refuseOsFileDrop(osDrop.refusal, dir, entries)) return;
      const destDir = dir ?? path;
      if (destDir) osDrop.onDrop(paths, destDir);
    },
    [osDrop, entries, path]
  );
  const { isDragOver, dropTarget } = useOsFileDrop(sectionRef, handleDrop, dropDirAt);
  return {
    setSectionRef,
    isDragOver: !!osDrop && isDragOver,
    dropDir: osDrop ? dropTarget : null,
  };
}
