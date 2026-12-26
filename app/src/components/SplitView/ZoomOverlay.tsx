import React from "react";
import {
  Button,
  Modal,
  Tooltip,
  useModalPortalContainer,
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { getActionAccelerator } from "@/services/keybindings";
import { actionLabel, actionTitle } from "@/services/actionLabel";
import { MEANING_ICONS } from "@/utils/meaningIcons";

/** Props for {@link ZoomOverlay}. */
export interface ZoomOverlayProps {
  /** The zoomed tab's display title; also the dialog's accessible name. */
  title: string;
  /** The tab's icon, shown before the title. */
  icon: React.ReactNode;
  /** Restore the panel (Escape, Shift+Escape, the Restore button, a scrim click). */
  onClose: () => void;
  /** Context-menu items for a right-click on the title. Omit for no menu. */
  menu?: React.ReactNode;
  /** The zoomed surface. */
  children: React.ReactNode;
}

/** Surfaces that own the Escape key while they have focus. */
const ESCAPE_OWNERS = ".xterm, .monaco-editor";

/**
 * Leave Escape to a focused terminal or code editor (#4329): vim,
 * less, fzf and Monaco's find widget all need it. There, Shift+Escape closes the
 * overlay instead — and is not passed on, so the terminal sees nothing.
 */
function handleEscape(event: KeyboardEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target?.closest(ESCAPE_OWNERS)) return;
  if (event.shiftKey) {
    event.stopPropagation();
    return;
  }
  event.preventDefault();
}

/** The overlay title: the tab icon and name, and the right-click tab menu. */
function ZoomTitle({ title, icon, menu }: Pick<ZoomOverlayProps, "title" | "icon" | "menu">) {
  // Portal the menu into the dialog: the modal disables pointer events outside
  // its content, which would leave a menu portalled to `document.body` dead (#1868).
  const container = useModalPortalContainer();
  const label = (
    <span className="zoom-overlay__label" data-testid="zoom-overlay-title">
      <span className="zoom-overlay__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="zoom-overlay__title">{title}</span>
    </span>
  );
  if (!menu) return label;
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger asChild>{label}</ContextMenuTrigger>
      <ContextMenuContent container={container}>{menu}</ContextMenuContent>
    </ContextMenuRoot>
  );
}

/**
 * How to leave the maximized view, in words (#8864): "restore", never "close",
 * which next to a tab's title reads as closing the tab and ending its session.
 */
export function restoreHint(accelerator: string | null): string {
  return accelerator ? `Shift+Esc or ${accelerator} to restore` : "Shift+Esc to restore";
}

/**
 * The panel zoom overlay ("Maximize panel"): one tab expanded over the whole
 * window, built on the shared {@link Modal} (#4329). It is a labelled modal
 * dialog that traps focus, restores the panel on Escape (Shift+Escape from
 * inside a terminal or editor) and returns focus to where it was when it
 * opened. Its head ends in a labelled Restore button instead of the modal's
 * close X (#8864): the tab and its session stay, only the layout comes back.
 */
export function ZoomOverlay({ title, icon, onClose, menu, children }: ZoomOverlayProps) {
  // The effective (possibly user-customised) Maximize panel binding (#4374).
  const zoomAccelerator = getActionAccelerator("zoom-panel");
  const RestoreIcon = MEANING_ICONS.restorePanel;
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="full"
      hideClose
      title={<ZoomTitle title={title} icon={icon} menu={menu} />}
      headExtra={
        <>
          <span className="zoom-overlay__hint" data-testid="zoom-overlay-hint">
            {restoreHint(zoomAccelerator)}
          </span>
          <Tooltip content={actionTitle("zoom-panel", { maximized: true })} side="bottom">
            <Button
              variant="ghost"
              size="sm"
              className="zoom-overlay__restore"
              icon={<RestoreIcon size={ICON_SIZE.sm} />}
              onClick={onClose}
              data-testid="zoom-overlay-restore"
            >
              {actionLabel("zoom-panel", { maximized: true })}
            </Button>
          </Tooltip>
        </>
      }
      onEscapeKeyDown={handleEscape}
      data-testid="zoom-overlay"
    >
      {/* Overlay host (#4331): a connection-state overlay may take focus from
          inside the zoomed surface, never from elsewhere in the app. */}
      <div className="zoom-overlay__content" data-overlay-host>
        {children}
      </div>
    </Modal>
  );
}
