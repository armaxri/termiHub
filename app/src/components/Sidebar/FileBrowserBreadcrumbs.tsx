import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Folder, HardDrive } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import {
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  MenuSeparator,
  Tooltip,
  TooltipLines,
} from "@/components/ui";
import { useCloseEllipsisGap } from "@/hooks/useCloseEllipsisGap";
import { useElementWidth } from "@/hooks/useElementWidth";
import { collapseCrumbs, splitPathSegments, type PathCrumb } from "@/utils/fileBrowserNav";
import { MIDDLE_TRUNCATION_TAIL_CHARS, splitForMiddleTruncation } from "@/utils/middleTruncation";
import { fileDropClassName, useFileDropTarget } from "@/components/FileList";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { rowTooltipPlacement } from "@/components/ui/rowTooltipPlacement";
/** Props for {@link CollapsingBreadcrumbs}. */
export interface CollapsingBreadcrumbsProps {
  /** The path currently shown by the file browser. */
  currentPath: string;
  /** Navigate the browser to an absolute path. */
  onNavigate: (path: string) => void;
  /**
   * Switch the bar to its path editor (#5540). When set, clicking the leaf
   * (current) folder or the empty space after the segments starts editing;
   * otherwise the leaf is inert.
   */
  onEdit?: () => void;
  /** Prefix of every `data-testid` (default `file-browser`). */
  testIdPrefix?: string;
  /** Accessible name of the breadcrumb `nav` (default "Path"). */
  label?: string;
  /**
   * Whether segments are drag-to-move drop targets (the sidebar file browser).
   * The transfer view's panes copy between sides instead, so their
   * breadcrumbs opt out (default `true`).
   */
  dropTargets?: boolean;
  /** Copy the full path to the clipboard; adds "Copy path" to the fold's menu (#5624). */
  onCopyPath?: () => void;
  /**
   * How a path is shown as text: the full-path tooltips and a UNC share
   * root's label (#7186). A local Windows path gets native backslashes via
   * `toDisplayPath`; the default shows paths verbatim. Navigation, drop
   * targets and test ids keep the internal path.
   */
  formatPath?: (path: string) => string;
}

const verbatim = (path: string) => path;

/**
 * A segment's visible text. The POSIX root is a drive glyph rather than a bare
 * "/" that reads as stray punctuation (#5624); its name stays for assistive
 * tech. A `truncated` segment splits into an ellipsizing head and a fixed
 * tail (the shared {@link splitForMiddleTruncation}), so CSS shortens it in
 * the middle ("5-a-rather-lo…bar-check").
 */
function CrumbText({
  label,
  truncated,
  tailChars = MIDDLE_TRUNCATION_TAIL_CHARS,
}: {
  label: string;
  truncated?: boolean;
  tailChars?: number;
}) {
  // The tail starts right at the drawn "…" (#6405); a head too narrow for its
  // first character and "…" draws "…" alone (#7247), never a bare stub.
  const closeGap = useCloseEllipsisGap(label);
  if (label === "/") {
    return (
      <>
        <HardDrive size={ICON_SIZE.xs} className="file-browser__crumb-root" aria-hidden />
        <span className="sr-only">/</span>
      </>
    );
  }
  const { head, tail } = truncated
    ? splitForMiddleTruncation(label, tailChars)
    : { head: label, tail: "" };
  if (tail) {
    return (
      <>
        <span className="file-browser__crumb-head">{head}</span>
        <span className="file-browser__crumb-tail" ref={closeGap} data-bare-head="ellipsis">
          {tail}
        </span>
      </>
    );
  }
  return <>{label}</>;
}

/**
 * How many end characters a cut leaf keeps (#6396). A short folder name (at
 * most twice the default tail) would not split at all and lose its end to a
 * plain ellipsis, so it keeps a third of its length instead (at least 3).
 */
function leafTailChars(label: string): number {
  const length = Array.from(label).length;
  return Math.min(MIDDLE_TRUNCATION_TAIL_CHARS, Math.max(3, Math.floor(length / 3)));
}

interface CrumbProps {
  label: string;
  path: string;
  isLeaf: boolean;
  onNavigate: (path: string) => void;
  onEdit?: () => void;
  testIdPrefix: string;
  dropTargets: boolean;
  /**
   * Shown middle-truncated: the leaf's direct parent in a tight row (#5624),
   * or a leaf wider than its room (#6396).
   */
  truncated?: boolean;
  /** Tooltip of a truncated segment (its name, or the full path for the leaf). */
  tooltip?: string;
  /** The filesystem / drive / share root: one marker style for icon and text (#6396). */
  isRoot?: boolean;
  /** Visible text when it differs from `label` (a UNC root in native form, #7186). */
  text?: string;
}

/**
 * One breadcrumb segment. An ancestor navigates on click; the leaf (the folder
 * being shown) opens the path editor instead, when the bar has one (#5540).
 * In the sidebar each segment is also a drop target for drag-to-move,
 * so a row can be dragged "up" into any ancestor folder; it
 * highlights valid vs refused drops.
 */
function Crumb({
  label,
  path,
  isLeaf,
  onNavigate,
  onEdit,
  testIdPrefix,
  dropTargets,
  truncated,
  tooltip,
  isRoot,
  text,
}: CrumbProps) {
  const dropId = dropTargets ? `crumb:${path}` : `${testIdPrefix}-crumb:${path}`;
  const { setNodeRef, highlight } = useFileDropTarget(
    dropId,
    { type: "file-dest", destDir: path },
    !dropTargets
  );
  const editsPath = isLeaf && !!onEdit;
  return (
    // A cut segment names itself whole in the shared tooltip (#9874); a whole
    // one stays quiet. Held shut rather than unwrapped, so the button keeps its
    // node (and its drop target) as the row folds and unfolds.
    <Tooltip content={tooltip} side="bottom" open={truncated && tooltip ? undefined : false}>
      {/* eslint-disable-next-line jsx-a11y/role-supports-aria-props -- aria-description is an ARIA 1.3 global attribute the lint does not know yet; a hidden describedby node would split the crumb, and the text is a fixed hint */}
      <button
        ref={setNodeRef}
        type="button"
        className={`file-browser__crumb${isRoot ? " file-browser__crumb--root" : ""}${
          editsPath ? " file-browser__crumb--edit" : ""
        }${highlight ? ` ${fileDropClassName(highlight)}` : ""}`}
        onClick={() => (isLeaf ? onEdit?.() : onNavigate(path))}
        disabled={isLeaf && !onEdit}
        aria-current={isLeaf ? "location" : undefined}
        aria-description={editsPath ? "Edit path" : undefined}
        // A cut segment's visible text is not its name (#7247): name it whole.
        aria-label={label === "/" ? "Root folder (/)" : truncated ? (text ?? label) : undefined}
        // The tooltip's text, for the audits and harness that read it (#9874).
        data-tooltip={truncated ? tooltip : undefined}
        // Per-segment id so a drag can target one ancestor (`dragTo`, #4007).
        data-testid={`${testIdPrefix}-crumb-${label}`}
        data-drop-highlight={highlight ?? undefined}
      >
        <CrumbText
          label={text ?? label}
          truncated={truncated}
          tailChars={isLeaf ? leafTailChars(text ?? label) : undefined}
        />
      </button>
    </Tooltip>
  );
}

/** Separator chevron between segments. */
function Sep() {
  return <ChevronRight size={ICON_SIZE.xs} className="file-browser__crumb-sep" aria-hidden />;
}

/**
 * The "…" segment: a menu of the folded ancestors, nearest the root first. Its
 * tooltip names the full path, so what is folded is readable without opening
 * the menu (#6396).
 */
function CollapsedCrumbs({
  hidden,
  currentPath,
  onNavigate,
  onCopyPath,
  testIdPrefix,
  formatPath,
}: {
  hidden: PathCrumb[];
  currentPath: string;
  onNavigate: (path: string) => void;
  onCopyPath?: () => void;
  testIdPrefix: string;
  formatPath: (path: string) => string;
}) {
  return (
    <DropdownMenuRoot>
      <Tooltip
        content={<TooltipLines lines={["Show collapsed folders", formatPath(currentPath)]} />}
        side="bottom"
        data-testid={`${testIdPrefix}-crumb-overflow-tooltip`}
      >
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="file-browser__crumb file-browser__crumb--overflow"
            aria-label="Show collapsed folders"
            data-testid={`${testIdPrefix}-crumb-overflow`}
          >
            …
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="start" sideOffset={4} data-testid={`${testIdPrefix}-crumb-menu`}>
        {hidden.map((crumb) => (
          // Each folded folder names its full path beside its row (#9874).
          <Tooltip
            key={crumb.path}
            content={formatPath(crumb.path)}
            side="right"
            placeAt={rowTooltipPlacement}
            closeOnLeave
          >
            <MenuItem
              icon={<Folder size={ICON_SIZE.sm} />}
              onSelect={() => onNavigate(crumb.path)}
              data-testid={`${testIdPrefix}-crumb-menu-${crumb.label}`}
            >
              {crumb.label}
            </MenuItem>
          </Tooltip>
        ))}
        {onCopyPath && (
          <>
            <MenuSeparator />
            <MenuItem
              icon={<MEANING_ICONS.copyPath size={ICON_SIZE.sm} />}
              onSelect={onCopyPath}
              data-testid={`${testIdPrefix}-crumb-menu-copy-path`}
            >
              Copy path
            </MenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

/**
 * The path as clickable breadcrumb segments (#5521). When the path is wider
 * than its row, the middle segments fold into one "…" (a menu of them) so the
 * leaf folder — and the root, when there is room — stays legible. The row is
 * always exactly one line (#6387): earlier segments fold first, then the root
 * and the "…" give way (#8119), and only a leaf wider than the row on its own
 * ends in an ellipsis. It never wraps or
 * scrolls. The full path is the row's tooltip (`title`, also what the system
 * harness reads) and the bar's "Copy path". Shared by the sidebar file browser
 * and the transfer view's panes (#5541).
 *
 * The decision uses the natural width of every segment, read from an invisible
 * measuring copy, against the row width from a `ResizeObserver` — so it never
 * oscillates with the layout it produces.
 */
export function CollapsingBreadcrumbs({
  currentPath,
  onNavigate,
  onEdit,
  testIdPrefix = "file-browser",
  label = "Path",
  dropTargets = true,
  onCopyPath,
  formatPath = verbatim,
}: CollapsingBreadcrumbsProps) {
  const crumbs = useMemo(() => splitPathSegments(currentPath), [currentPath]);
  // A UNC share root's label is a path itself (`//wsl$/Ubuntu`): show it in
  // the platform's form. Drive (`C:`) and POSIX (`/`) roots read as they are.
  const crumbText = (crumb: PathCrumb, i: number) =>
    i === 0 && crumb.label.startsWith("//") ? formatPath(crumb.label) : crumb.label;
  const [observeNav, width] = useElementWidth<HTMLElement>();
  const measureRef = useRef<HTMLSpanElement | null>(null);
  const [observeMeasure, measureWidth] = useElementWidth<HTMLSpanElement>();
  const setMeasureRef = useCallback(
    (node: HTMLSpanElement | null) => {
      measureRef.current = node;
      observeMeasure(node);
    },
    [observeMeasure]
  );
  const [metrics, setMetrics] = useState<{ widths: number[]; ellipsisWidth: number } | null>(null);

  // Re-measure when the segments change or the copy's own width does (fonts).
  useLayoutEffect(() => {
    const nodes = measureRef.current ? Array.from(measureRef.current.children) : [];
    const widthOf = (el: Element | undefined) => el?.getBoundingClientRect().width ?? 0;
    setMetrics({
      widths: crumbs.map((_, i) => widthOf(nodes[i])),
      ellipsisWidth: widthOf(nodes[crumbs.length]),
    });
  }, [crumbs, measureWidth]);

  const { hiddenStart, hiddenEnd, parentWidth, leafCut, foldDropped } =
    metrics && metrics.widths.length === crumbs.length && metrics.widths.every((w) => w > 0)
      ? collapseCrumbs({ available: width, ...metrics })
      : { hiddenStart: 0, hiddenEnd: 0 };
  const hidden = crumbs.slice(hiddenStart, hiddenEnd);
  const last = crumbs.length - 1;

  const renderCrumb = (crumb: PathCrumb, i: number, sep: boolean) => {
    const truncatedParent = parentWidth !== undefined && i === hiddenEnd && i !== last;
    const truncatedLeaf = !!leafCut && i === last;
    const truncated = truncatedParent || truncatedLeaf;
    return (
      <span
        className={`file-browser__crumb-group${i === last ? " file-browser__crumb-group--leaf" : ""}${
          truncated ? " file-browser__crumb-group--truncated" : ""
        }`}
        style={truncatedParent ? { maxWidth: `${parentWidth}px` } : undefined}
        key={crumb.path}
      >
        {sep && <Sep />}
        <Crumb
          label={crumb.label}
          path={crumb.path}
          isLeaf={i === last}
          onNavigate={onNavigate}
          onEdit={onEdit}
          testIdPrefix={testIdPrefix}
          dropTargets={dropTargets}
          truncated={truncated}
          tooltip={truncatedLeaf ? formatPath(currentPath) : crumbText(crumb, i)}
          isRoot={i === 0 && crumbs.length > 1}
          text={crumbText(crumb, i)}
        />
      </span>
    );
  };

  return (
    <nav
      ref={observeNav}
      className="file-browser__breadcrumbs"
      aria-label={label}
      // The shown path, for the harness that reads which folder is open; not a
      // tooltip (#9874: a native title here stacked on the crumbs' own).
      data-path={formatPath(currentPath)}
      data-testid={`${testIdPrefix}-current-path`}
      data-collapsed={hidden.length > 0 ? hidden.length : undefined}
    >
      {crumbs.slice(0, hiddenStart).map((c, i) => renderCrumb(c, i, i > 0))}
      {hidden.length > 0 && !foldDropped && (
        <span className="file-browser__crumb-group" key="collapsed">
          {hiddenStart > 0 && <Sep />}
          <CollapsedCrumbs
            hidden={hidden}
            currentPath={currentPath}
            onNavigate={onNavigate}
            onCopyPath={onCopyPath}
            testIdPrefix={testIdPrefix}
            formatPath={formatPath}
          />
        </span>
      )}
      {crumbs.slice(hiddenEnd).map((c, j) => {
        const i = hiddenEnd + j;
        // No "›" before the first visible segment (a folded root, no "…").
        return renderCrumb(c, i, j > 0 || hiddenStart > 0 || (hidden.length > 0 && !foldDropped));
      })}
      {onEdit && (
        // The empty space after the segments: a click there edits the path
        // (#5540). Pointer-only — the leaf segment and the edit shortcut are
        // the keyboard ways in — so it stays out of the tab order and a11y tree.
        <span
          className="file-browser__crumb-fill"
          onClick={onEdit}
          aria-hidden="true"
          data-testid={`${testIdPrefix}-path-edit`}
        />
      )}
      {/* Natural widths of every segment (with its separator) plus the "…". */}
      <span className="file-browser__crumb-measure" ref={setMeasureRef} aria-hidden="true">
        {crumbs.map((crumb, i) => (
          <span
            className={`file-browser__crumb-group${
              i === crumbs.length - 1 ? " file-browser__crumb-group--leaf" : ""
            }`}
            key={crumb.path}
          >
            {i > 0 && <Sep />}
            <span className="file-browser__crumb">
              <CrumbText label={crumbText(crumb, i)} />
            </span>
          </span>
        ))}
        <span className="file-browser__crumb-group">
          <Sep />
          <span className="file-browser__crumb file-browser__crumb--overflow">…</span>
        </span>
      </span>
    </nav>
  );
}
