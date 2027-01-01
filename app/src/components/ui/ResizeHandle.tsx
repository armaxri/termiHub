/**
 * The app's one resize handle (#10050, #10068).
 *
 * Every docked edge that can be dragged renders this component: the sidebar's
 * side edge, the sidebar sections' separator, the Transfers panel's top edge
 * and the split view's dividers. It owns the `.resize-handle` look (App.css),
 * the hint in the shared {@link Tooltip} on hover and keyboard focus, and names
 * what a double-click does. The drag, the keys and the aria come from the
 * owner: `useDragResize`'s props for an edge in the app's own layout, or
 * react-resizable-panels' `Separator` for a split divider. The rule is in
 * docs/design-system.md, "Resize handles"; `hooks/oneResizeHandle.guard.test.ts`
 * fails on a handle wired anywhere else.
 */

import { forwardRef, type ComponentProps, type CSSProperties } from "react";
import { Separator } from "react-resizable-panels";
import type { DragResizeHandleProps } from "@/hooks/useDragResize";
import { Tooltip, type TooltipProps } from "./Tooltip";

/**
 * What a double-click on the handle does: even out the two neighbours, switch
 * between the default and the largest size, or reset the edge to its default.
 */
export type ResizeDoubleClick = "even-out" | "toggle-size" | "reset";

const DOUBLE_CLICK_PHRASE: Record<ResizeDoubleClick, string> = {
  "even-out": "double-click to even out",
  "toggle-size": "double-click to switch between the default and the largest size",
  reset: "double-click to reset",
};

/** The handle's hint: drag, the double-click, the keys. One sentence for every edge. */
export function resizeHandleHint(doubleClick: ResizeDoubleClick): string {
  return `Drag to resize, ${DOUBLE_CLICK_PHRASE[doubleClick]}. When focused, the arrow keys resize it.`;
}

type SeparatorProps = ComponentProps<typeof Separator>;

/**
 * A `Separator` the shared `Tooltip` can wrap (#9917). The Tooltip's trigger
 * hands its child a `ref` and `onFocus`/`onBlur`, but `Separator` takes its
 * ref as `elementRef` and sets its own `onFocus`/`onBlur` over any passed in.
 * So the ref goes to `elementRef`, and focus is caught in the capture phase,
 * which the separator leaves alone: keyboard focus then shows the hint too.
 */
const TooltipSeparator = forwardRef<HTMLDivElement, SeparatorProps>(function TooltipSeparator(
  { onFocus, onBlur, ...props },
  ref
) {
  return <Separator {...props} elementRef={ref} onFocusCapture={onFocus} onBlurCapture={onBlur} />;
});

interface ResizeHandleCommon {
  /** What a double-click does; the hint says so. */
  doubleClick: ResizeDoubleClick;
  /** The side of the handle the hint opens on. */
  side: TooltipProps["side"];
  /** An extra class for the handle's place in its owner's layout. */
  className?: string;
  style?: CSSProperties;
}

/** An edge in the app's own layout, driven by `useDragResize`. */
interface DragResizeHandle extends ResizeHandleCommon {
  /**
   * The props `useDragResize` returns, including its `onDoubleClick`; `null`
   * while there is nothing to resize (the element then keeps its place
   * without being a handle).
   */
  handleProps: DragResizeHandleProps | null;
  /** Whether a drag is in progress. */
  isResizing: boolean;
  "data-testid": string;
  separator?: never;
}

/** A split divider: react-resizable-panels' `Separator`, with its own keys. */
interface SplitResizeHandle extends ResizeHandleCommon {
  /**
   * The Separator's props. Its `id` also becomes its `data-testid` (the
   * library overrides a passed one). The library's own double-click is off:
   * `onDoubleClick` does what `doubleClick` names.
   */
  separator: Omit<SeparatorProps, "className" | "disableDoubleClick" | "style"> & {
    id: string;
    "aria-label": string;
    onDoubleClick: () => void;
  };
  handleProps?: never;
  isResizing?: never;
}

export type ResizeHandleProps = DragResizeHandle | SplitResizeHandle;

/** The one resize handle every docked edge renders. */
export function ResizeHandle(props: ResizeHandleProps) {
  const { doubleClick, side, className, style } = props;
  const extra = className ? ` ${className}` : "";

  if (props.separator) {
    const { id, ...separator } = props.separator;
    return (
      <Tooltip content={resizeHandleHint(doubleClick)} side={side}>
        <TooltipSeparator
          {...separator}
          id={id}
          data-testid={id}
          className={`resize-handle${extra}`}
          style={style}
          disableDoubleClick
        />
      </Tooltip>
    );
  }

  const { handleProps, isResizing } = props;
  if (!handleProps) {
    return <div className={className} data-testid={props["data-testid"]} style={style} />;
  }
  return (
    <Tooltip content={resizeHandleHint(doubleClick)} side={side}>
      <div
        className={`resize-handle${extra}${isResizing ? " resize-handle--active" : ""}`}
        data-testid={props["data-testid"]}
        style={style}
        {...handleProps}
      />
    </Tooltip>
  );
}
